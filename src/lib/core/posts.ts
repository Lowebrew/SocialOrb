// Creating and editing posts: validation, image storage, approval requests and
// publishing. Independent of the web layer (no cookies, forms or revalidation) so
// every caller gets the same rules. Callers authenticate the person; the role and
// workspace checks happen here.

import { prisma } from "@/lib/db/client";
import { can } from "@/lib/auth/permissions";
import { getAdapter } from "@/lib/adapters";
import { publishPost } from "@/lib/core/publish";
import { notifyApprovalRequested } from "@/lib/notify/events";
import { EDITABLE_STATUSES } from "@/lib/core/post-status";
import { deleteMedia, MAX_IMAGES_PER_POST, saveImage } from "@/lib/media/store";
import { parseScheduledAt } from "@/lib/time";
import type { MediaDescriptor, Network } from "@/lib/shared/types";
import type { SocialAccount } from "@prisma/client";

// Who is acting, and in which workspace. `via: "ai"` is an AI assistant acting
// for that person: it may only save drafts and submit them for approval, and
// only edit posts that are still drafts. A person must publish, schedule and
// approve. These limits live here so no caller can skip them.
export interface Actor {
  userId: string;
  workspaceId: string;
  role: string;
  via?: "ai";
}

const AI_MODES: readonly PostMode[] = ["draft", "approval"];
const AI_MODE_ERROR = "AI assistants can only save drafts or submit them for approval. A person publishes and schedules.";

export const POST_MODES = ["publish", "schedule", "approval", "draft"] as const;
export type PostMode = (typeof POST_MODES)[number];

export interface PostRequest {
  body: string;
  mode: PostMode;
  accountIds: string[];
  scheduledAt?: string; // ISO time with an explicit offset or Z
  // Network-specific extras; only those for the selected networks are used.
  redditSubreddit?: string;
  redditTitle?: string;
  instagramImageUrl?: string;
  videoUrl?: string;
  youtubeTitle?: string;
  youtubePrivacy?: string;
  // Edits only: existing images to keep. An `alt` replaces the stored alt text.
  keepMedia?: { assetId: string; alt?: string }[];
  newImages?: { file: File; alt?: string }[];
}

export type SaveResult =
  | { error: string }
  | { error?: undefined; postId: string; mode: "draft" }
  | { error?: undefined; postId: string; mode: "approval" }
  | { error?: undefined; postId: string; mode: "schedule"; scheduledAt: Date }
  | { error?: undefined; postId: string; mode: "publish"; published: number; failed: number };

interface Prepared {
  body: string;
  mode: PostMode;
  accounts: SocialAccount[];
  config: Record<string, Record<string, string>>;
  scheduledAt: Date | null;
  keptMedia: MediaDescriptor[]; // existing images kept (edit only), alt text updated
  newImages: { file: File; alt?: string }[];
}

export function parseMediaJson(json: string | null | undefined): MediaDescriptor[] {
  try {
    return JSON.parse(json || "[]") as MediaDescriptor[];
  } catch {
    return [];
  }
}

const cleanAlt = (alt: string) => alt.trim().slice(0, 1000) || undefined;

// Validates a create or edit request. Writes nothing.
async function preparePost(
  req: PostRequest,
  actor: Actor,
  existingMedia: MediaDescriptor[] = [],
): Promise<{ input: Prepared; error?: undefined } | { input?: undefined; error: string }> {
  const body = req.body.trim();
  const mode: PostMode = POST_MODES.includes(req.mode) ? req.mode : "publish";
  const scheduledRaw = (req.scheduledAt ?? "").trim();
  const accountIds = [...new Set(req.accountIds.filter(Boolean))];
  const text = (value: string | undefined) => (value ?? "").trim();

  if (!body) return { error: "Post body cannot be empty." };
  if (accountIds.length === 0 && mode !== "draft") return { error: "Select at least one account to post to." };

  // Only connected accounts in the caller's workspace may be targeted.
  const accounts = await prisma.socialAccount.findMany({
    where: { id: { in: accountIds }, workspaceId: actor.workspaceId, status: "connected" },
  });
  if (accounts.length !== accountIds.length) {
    return { error: "One or more selected accounts aren't available in this workspace." };
  }

  const keep = new Map((req.keepMedia ?? []).map((m) => [m.assetId, m.alt]));
  const keptMedia = existingMedia
    .filter((m) => keep.has(m.assetId))
    .map((m) => ({ ...m, alt: cleanAlt(keep.get(m.assetId) ?? m.alt ?? "") }));
  const newImages = (req.newImages ?? []).map(({ file, alt }) => ({ file, alt: cleanAlt(alt ?? "") }));
  const imageCount = keptMedia.length + newImages.length;
  if (imageCount > MAX_IMAGES_PER_POST) return { error: `Attach at most ${MAX_IMAGES_PER_POST} images.` };

  // Enforce the tightest character and image limits among the selected networks.
  // (Networks with maxMedia 0 just post without the images — the composer says so.)
  for (const acct of accounts) {
    const cap = getAdapter(acct.network as Network).capabilities();
    if (body.length > cap.limits.maxChars) {
      return { error: `Post is too long for ${acct.network} (max ${cap.limits.maxChars} chars).` };
    }
    if (cap.limits.maxMedia > 0 && imageCount > cap.limits.maxMedia) {
      return { error: `${acct.network} allows at most ${cap.limits.maxMedia} image(s) per post.` };
    }
  }

  // Network-specific extras. Drafts may be incomplete; everything else must be publishable.
  const strict = mode !== "draft";
  const config: Record<string, Record<string, string>> = {};
  if (accounts.some((a) => a.network === "reddit")) {
    const subreddit = text(req.redditSubreddit);
    const title = text(req.redditTitle);
    if (strict && (!subreddit || !title)) {
      return { error: "Reddit is selected — a subreddit and a title are required." };
    }
    config.reddit = { subreddit, title };
  }
  if (accounts.some((a) => a.network === "instagram")) {
    // Instagram needs media: an uploaded image, or (legacy) a public image URL.
    const imageUrl = text(req.instagramImageUrl);
    if (strict && !imageUrl && imageCount === 0) {
      return { error: "Instagram is selected — attach an image (Instagram has no text-only posts)." };
    }
    if (imageUrl) config.instagram = { imageUrl };
  }

  const youtube = accounts.some((a) => a.network === "youtube");
  const tiktok = accounts.some((a) => a.network === "tiktok");
  if (youtube || tiktok) {
    const videoUrl = text(req.videoUrl);
    const which = [youtube && "YouTube", tiktok && "TikTok"].filter(Boolean).join(" and ");
    if (strict && !videoUrl) {
      return { error: `${which} ${youtube && tiktok ? "are" : "is"} selected — a video URL is required (video-only networks).` };
    }
    if (videoUrl) {
      let parsed: URL | null = null;
      try {
        parsed = new URL(videoUrl);
      } catch {}
      if (!parsed || parsed.protocol !== "https:") return { error: "The video URL must be a valid https:// link." };
    }
    if (youtube) {
      const privacy = req.youtubePrivacy ?? "public";
      config.youtube = {
        videoUrl,
        title: text(req.youtubeTitle).slice(0, 100),
        privacy: ["public", "unlisted", "private"].includes(privacy) ? privacy : "public",
      };
    }
    if (tiktok) config.tiktok = { videoUrl };
  }

  // Schedule: required for "schedule", optional for "approval" (publish at that
  // time once approved) and "draft" (remembered for later).
  let scheduledAt: Date | null = null;
  if (scheduledRaw && mode !== "publish") {
    scheduledAt = parseScheduledAt(scheduledRaw);
    if (!scheduledAt) return { error: "Invalid schedule date." };
    if (mode !== "draft" && scheduledAt.getTime() < Date.now() - 60_000) return { error: "Pick a time in the future." };
  }
  if (mode === "schedule" && !scheduledAt) return { error: "Pick a date/time to schedule." };

  return { input: { body, mode, accounts, config, scheduledAt, keptMedia, newImages } };
}

function statusFor(mode: PostMode): string {
  return mode === "approval" ? "pending_approval" : mode === "schedule" ? "scheduled" : mode === "draft" ? "draft" : "publishing";
}

async function storeNewImages(input: Prepared, actor: Actor): Promise<MediaDescriptor[]> {
  const stored: MediaDescriptor[] = [];
  try {
    for (const { file, alt } of input.newImages) {
      const s = await saveImage(file, { workspaceId: actor.workspaceId, userId: actor.userId });
      stored.push({ assetId: s.id, mime: s.mime, width: s.width, height: s.height, alt });
    }
    return stored;
  } catch (err) {
    await deleteMedia(stored.map((m) => m.assetId)).catch(() => {});
    throw err;
  }
}

// What follows a successful write: ask for approval, or publish now.
async function afterSave(postId: string, input: Prepared, actor: Actor): Promise<SaveResult> {
  if (input.mode === "approval") {
    await prisma.approval.create({ data: { postId, requestedById: actor.userId } });
    await notifyApprovalRequested({ postId, requesterId: actor.userId });
    return { postId, mode: "approval" };
  }
  if (input.mode === "draft") return { postId, mode: "draft" };
  if (input.mode === "schedule") return { postId, mode: "schedule", scheduledAt: input.scheduledAt! };
  const res = await publishPost(postId, { actorId: actor.userId });
  return { postId, mode: "publish", published: res.published, failed: res.failed };
}

export async function createPost(actor: Actor, req: PostRequest): Promise<SaveResult> {
  if (!can(actor.role, "compose")) return { error: "Your role can't create posts (viewer is read-only)." };
  if (actor.via === "ai" && !AI_MODES.includes(req.mode)) return { error: AI_MODE_ERROR };

  const prepared = await preparePost(req, actor);
  if (!prepared.input) return { error: prepared.error };
  const input = prepared.input;

  let media: MediaDescriptor[] = [];
  let postId: string;
  try {
    media = await storeNewImages(input, actor);
    const post = await prisma.post.create({
      data: {
        workspaceId: actor.workspaceId,
        authorId: actor.userId,
        body: input.body,
        mediaJson: JSON.stringify(media),
        configJson: JSON.stringify(input.config),
        status: statusFor(input.mode),
        source: actor.via === "ai" ? "ai" : "person",
        scheduledAt: input.scheduledAt,
        targets: { create: input.accounts.map((a) => ({ socialAccountId: a.id })) },
      },
    });
    postId = post.id;
    if (actor.via === "ai") {
      await prisma.auditLog.create({ data: { workspaceId: actor.workspaceId, userId: actor.userId, action: "post.create", detail: `post=${post.id} via=ai` } });
    }
  } catch (err) {
    await deleteMedia(media.map((m) => m.assetId)).catch(() => {});
    return { error: err instanceof Error ? err.message : "Couldn't save the post." };
  }
  return afterSave(postId, input, actor);
}

// Edit a post that hasn't gone out yet (draft / scheduled / pending approval / failed).
export async function updatePost(actor: Actor, postId: string, req: PostRequest): Promise<SaveResult> {
  if (!can(actor.role, "compose")) return { error: "Your role can't edit posts." };
  if (actor.via === "ai" && !AI_MODES.includes(req.mode)) return { error: AI_MODE_ERROR };
  const editable: readonly string[] = actor.via === "ai" ? ["draft"] : EDITABLE_STATUSES;

  const post = await prisma.post.findFirst({
    where: { id: postId, workspaceId: actor.workspaceId },
    include: { approvals: true },
  });
  if (!post) return { error: "Post not found." };
  if (!editable.includes(post.status)) {
    return {
      error: actor.via === "ai" ? "AI assistants can only edit drafts." : "Only drafts, scheduled, pending and failed posts can be edited.",
    };
  }

  const existingMedia = parseMediaJson(post.mediaJson);
  const prepared = await preparePost(req, actor, existingMedia);
  if (!prepared.input) return { error: prepared.error };
  const input = prepared.input;

  // Approved content can't be changed and sent out without another approval,
  // unless the editor can approve it themselves.
  const wasApproved = post.approvals.some((a) => a.status === "approved");
  if (wasApproved && !can(actor.role, "approve") && (input.mode === "publish" || input.mode === "schedule")) {
    return { error: "This post was approved — changes need re-approval. Choose “Request approval” or save as a draft." };
  }

  let added: MediaDescriptor[] = [];
  try {
    added = await storeNewImages(input, actor);
    const media = [...input.keptMedia, ...added];
    await prisma.$transaction(async (tx) => {
      // Optimistic lock: fail if the post changed (e.g. the scheduler started publishing it).
      const claim = await tx.post.updateMany({
        where: { id: post.id, updatedAt: post.updatedAt, status: { in: [...editable] } },
        data: {
          body: input.body,
          mediaJson: JSON.stringify(media),
          configJson: JSON.stringify(input.config),
          status: statusFor(input.mode),
          scheduledAt: input.scheduledAt,
          // Text an assistant touched is labelled, so reviewers know.
          ...(actor.via === "ai" ? { source: "ai" } : {}),
        },
      });
      if (claim.count === 0) throw new Error("The post changed while you were editing it (it may have started publishing). Reload and try again.");
      // Nothing has gone out (editable statuses only), so the targets are rebuilt from scratch.
      await tx.postTarget.deleteMany({ where: { postId: post.id } });
      await tx.postTarget.createMany({ data: input.accounts.map((a) => ({ postId: post.id, socialAccountId: a.id })) });
      // An open approval request was for the old content.
      await tx.approval.updateMany({ where: { postId: post.id, status: "pending" }, data: { status: "superseded" } });
      await tx.auditLog.create({ data: { workspaceId: actor.workspaceId, userId: actor.userId, action: "post.edit", detail: `post=${post.id}${actor.via === "ai" ? " via=ai" : ""}` } });
    });
  } catch (err) {
    await deleteMedia(added.map((m) => m.assetId)).catch(() => {});
    return { error: err instanceof Error ? err.message : "Couldn't save the post." };
  }

  // Images removed in the edit.
  const kept = new Set(input.keptMedia.map((m) => m.assetId));
  await deleteMedia(existingMedia.filter((m) => !kept.has(m.assetId)).map((m) => m.assetId)).catch(() => {});
  return afterSave(post.id, input, actor);
}
