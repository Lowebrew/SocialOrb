"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/db/client";
import { can } from "@/lib/auth/permissions";
import { actionContext, type WorkspaceContext } from "@/lib/auth/workspace";
import { getAdapter } from "@/lib/adapters";
import { publishPost } from "@/lib/core/publish";
import { notifyApprovalRequested, notifyPostDecision } from "@/lib/notify/events";
import { EDITABLE_STATUSES, PUBLISHABLE_STATUSES } from "@/lib/core/post-status";
import type { ActionResult, MediaDescriptor, Network } from "@/lib/shared/types";
import { deleteMedia, MAX_IMAGES_PER_POST, saveImage } from "@/lib/media/store";
import { formatDateTime, parseScheduledAt } from "@/lib/time";
import { getViewerTimeZone } from "@/lib/viewer-time-zone";
import type { SocialAccount } from "@prisma/client";

type Mode = "publish" | "schedule" | "approval" | "draft";
const MODES: Mode[] = ["publish", "schedule", "approval", "draft"];

interface PostInput {
  body: string;
  mode: Mode;
  accounts: SocialAccount[];
  config: Record<string, Record<string, string>>;
  scheduledAt: Date | null;
  keptMedia: MediaDescriptor[]; // existing images kept (edit only), alt text updated
  newImages: File[];
  newAlts: string[];
}

function parseMediaJson(json: string | null | undefined): MediaDescriptor[] {
  try {
    return JSON.parse(json || "[]") as MediaDescriptor[];
  } catch {
    return [];
  }
}

// Validates the composer form (create and edit share it). Writes nothing.
async function parsePostForm(
  formData: FormData,
  context: WorkspaceContext,
  existingMedia: MediaDescriptor[] = [],
): Promise<{ input: PostInput; error?: undefined } | { input?: undefined; error: string }> {
  const body = String(formData.get("body") ?? "").trim();
  const modeRaw = String(formData.get("mode") ?? "publish") as Mode;
  const mode: Mode = MODES.includes(modeRaw) ? modeRaw : "publish";
  const scheduledRaw = String(formData.get("scheduledAt") ?? "").trim();
  const accountIds = [...new Set(formData.getAll("accountIds").map(String).filter(Boolean))];

  if (!body) return { error: "Post body cannot be empty." };
  if (accountIds.length === 0 && mode !== "draft") return { error: "Select at least one account to post to." };

  // Only connected accounts in the caller's workspace may be targeted.
  const accounts = await prisma.socialAccount.findMany({
    where: { id: { in: accountIds }, workspaceId: context.workspaceId, status: "connected" },
  });
  if (accounts.length !== accountIds.length) {
    return { error: "One or more selected accounts aren't available in this workspace." };
  }

  const keep = new Set(formData.getAll("keepMedia").map(String));
  const keptMedia = existingMedia
    .filter((m) => keep.has(m.assetId))
    .map((m) => {
      const alt = String(formData.get(`alt_${m.assetId}`) ?? m.alt ?? "").trim().slice(0, 1000);
      return { ...m, alt: alt || undefined };
    });
  const newImages = formData.getAll("images").filter((f): f is File => f instanceof File && f.size > 0);
  const newAlts = formData.getAll("imageAlt").map((a) => String(a).trim().slice(0, 1000));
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
    const subreddit = String(formData.get("redditSubreddit") ?? "").trim();
    const title = String(formData.get("redditTitle") ?? "").trim();
    if (strict && (!subreddit || !title)) {
      return { error: "Reddit is selected — a subreddit and a title are required." };
    }
    config.reddit = { subreddit, title };
  }
  if (accounts.some((a) => a.network === "instagram")) {
    // Instagram needs media: an uploaded image, or (legacy) a public image URL.
    const imageUrl = String(formData.get("instagramImageUrl") ?? "").trim();
    if (strict && !imageUrl && imageCount === 0) {
      return { error: "Instagram is selected — attach an image (Instagram has no text-only posts)." };
    }
    if (imageUrl) config.instagram = { imageUrl };
  }

  const youtube = accounts.some((a) => a.network === "youtube");
  const tiktok = accounts.some((a) => a.network === "tiktok");
  if (youtube || tiktok) {
    const videoUrl = String(formData.get("videoUrl") ?? "").trim();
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
      const privacy = String(formData.get("youtubePrivacy") ?? "public");
      config.youtube = {
        videoUrl,
        title: String(formData.get("youtubeTitle") ?? "").trim().slice(0, 100),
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

  return { input: { body, mode, accounts, config, scheduledAt, keptMedia, newImages, newAlts } };
}

function statusFor(mode: Mode): string {
  return mode === "approval" ? "pending_approval" : mode === "schedule" ? "scheduled" : mode === "draft" ? "draft" : "publishing";
}

async function storeNewImages(input: PostInput, context: WorkspaceContext): Promise<MediaDescriptor[]> {
  const stored: MediaDescriptor[] = [];
  try {
    for (const [i, file] of input.newImages.entries()) {
      const s = await saveImage(file, { workspaceId: context.workspaceId, userId: context.user.id });
      stored.push({ assetId: s.id, mime: s.mime, width: s.width, height: s.height, alt: input.newAlts[i] || undefined });
    }
    return stored;
  } catch (err) {
    await deleteMedia(stored.map((m) => m.assetId)).catch(() => {});
    throw err;
  }
}

async function afterSave(postId: string, input: PostInput, context: WorkspaceContext, verb: string): Promise<ActionResult> {
  revalidatePath("/posts");
  revalidatePath("/calendar");
  if (input.mode === "approval") {
    await prisma.approval.create({ data: { postId, requestedById: context.user.id } });
    await notifyApprovalRequested({ postId, requesterId: context.user.id });
    return { ok: `Post ${verb} and submitted for approval.` };
  }
  if (input.mode === "draft") return { ok: `Draft ${verb === "created" ? "saved" : verb}.` };
  if (input.mode === "schedule") {
    return { ok: `Scheduled for ${formatDateTime(input.scheduledAt!, await getViewerTimeZone())}.` };
  }
  const res = await publishPost(postId, { actorId: context.user.id });
  return { ok: `Published to ${res.published} account(s)${res.failed ? `, ${res.failed} failed` : ""}.` };
}

export async function createPostAction(_prev: unknown, formData: FormData): Promise<ActionResult> {
  const { context, error } = await actionContext();
  if (!context) return { error };
  if (!can(context.role, "compose")) return { error: "Your role can't create posts (viewer is read-only)." };

  const parsed = await parsePostForm(formData, context);
  if (!parsed.input) return { error: parsed.error };
  const input = parsed.input;

  let media: MediaDescriptor[] = [];
  let postId: string;
  try {
    media = await storeNewImages(input, context);
    const post = await prisma.post.create({
      data: {
        workspaceId: context.workspaceId,
        authorId: context.user.id,
        body: input.body,
        mediaJson: JSON.stringify(media),
        configJson: JSON.stringify(input.config),
        status: statusFor(input.mode),
        scheduledAt: input.scheduledAt,
        targets: { create: input.accounts.map((a) => ({ socialAccountId: a.id })) },
      },
    });
    postId = post.id;
  } catch (err) {
    await deleteMedia(media.map((m) => m.assetId)).catch(() => {});
    return { error: err instanceof Error ? err.message : "Couldn't save the post." };
  }
  return afterSave(postId, input, context, "created");
}

// Edit a post that hasn't gone out yet (draft / scheduled / pending approval / failed).
export async function updatePostAction(_prev: unknown, formData: FormData): Promise<ActionResult> {
  const { context, error } = await actionContext();
  if (!context) return { error };
  if (!can(context.role, "compose")) return { error: "Your role can't edit posts." };

  const postId = String(formData.get("postId") ?? "");
  const post = await prisma.post.findFirst({
    where: { id: postId, workspaceId: context.workspaceId },
    include: { approvals: true },
  });
  if (!post) return { error: "Post not found." };
  if (!(EDITABLE_STATUSES as readonly string[]).includes(post.status)) {
    return { error: "Only drafts, scheduled, pending and failed posts can be edited." };
  }

  const existingMedia = parseMediaJson(post.mediaJson);
  const parsed = await parsePostForm(formData, context, existingMedia);
  if (!parsed.input) return { error: parsed.error };
  const input = parsed.input;

  // Approved content can't be changed and sent out without another approval,
  // unless the editor can approve it themselves.
  const wasApproved = post.approvals.some((a) => a.status === "approved");
  if (wasApproved && !can(context.role, "approve") && (input.mode === "publish" || input.mode === "schedule")) {
    return { error: "This post was approved — changes need re-approval. Choose “Request approval” or save as a draft." };
  }

  let added: MediaDescriptor[] = [];
  try {
    added = await storeNewImages(input, context);
    const media = [...input.keptMedia, ...added];
    await prisma.$transaction(async (tx) => {
      // Optimistic lock: fail if the post changed (e.g. the scheduler started publishing it).
      const claim = await tx.post.updateMany({
        where: { id: post.id, updatedAt: post.updatedAt, status: { in: [...EDITABLE_STATUSES] } },
        data: {
          body: input.body,
          mediaJson: JSON.stringify(media),
          configJson: JSON.stringify(input.config),
          status: statusFor(input.mode),
          scheduledAt: input.scheduledAt,
        },
      });
      if (claim.count === 0) throw new Error("The post changed while you were editing it (it may have started publishing). Reload and try again.");
      // Nothing has gone out (editable statuses only), so the targets are rebuilt from scratch.
      await tx.postTarget.deleteMany({ where: { postId: post.id } });
      await tx.postTarget.createMany({ data: input.accounts.map((a) => ({ postId: post.id, socialAccountId: a.id })) });
      // An open approval request was for the old content.
      await tx.approval.updateMany({ where: { postId: post.id, status: "pending" }, data: { status: "superseded" } });
      await tx.auditLog.create({ data: { workspaceId: context.workspaceId, userId: context.user.id, action: "post.edit", detail: `post=${post.id}` } });
    });
  } catch (err) {
    await deleteMedia(added.map((m) => m.assetId)).catch(() => {});
    return { error: err instanceof Error ? err.message : "Couldn't save the post." };
  }

  // Images removed in the edit.
  const kept = new Set(input.keptMedia.map((m) => m.assetId));
  await deleteMedia(existingMedia.filter((m) => !kept.has(m.assetId)).map((m) => m.assetId)).catch(() => {});
  return afterSave(post.id, input, context, "updated");
}

export async function deletePostAction(_prev: ActionResult, formData: FormData): Promise<ActionResult> {
  const { context, error } = await actionContext();
  if (!context) return { error };
  if (!can(context.role, "compose")) return { error: "Your role can't delete posts." };
  const postId = String(formData.get("postId") ?? "");

  const post = await prisma.post.findFirst({ where: { id: postId, workspaceId: context.workspaceId } });
  if (!post) return { error: "Post not found." };
  // Published history is kept unless an approver/admin removes it.
  const wentOut = post.status === "published" || post.status === "partial";
  if (wentOut && !can(context.role, "approve")) return { error: "Only approvers and admins can delete published posts." };

  const res = await prisma.post.deleteMany({ where: { id: post.id, status: { not: "publishing" } } });
  if (res.count === 0) return { error: "This post is publishing right now — try again in a moment." };
  await deleteMedia(parseMediaJson(post.mediaJson).map((m) => m.assetId)).catch(() => {});
  await prisma.auditLog.create({
    data: { workspaceId: context.workspaceId, userId: context.user.id, action: "post.delete", detail: `post=${post.id} status=${post.status}` },
  });
  revalidatePath("/posts");
  revalidatePath("/calendar");
  return wentOut ? { ok: "Removed from SocialTroll. It stays live on the networks." } : {};
}

// Scheduled -> draft (keeps the chosen time so it can be rescheduled).
export async function unschedulePostAction(_prev: ActionResult, formData: FormData): Promise<ActionResult> {
  const { context, error } = await actionContext();
  if (!context) return { error };
  if (!can(context.role, "compose")) return { error: "Your role can't change posts." };
  const res = await prisma.post.updateMany({
    where: { id: String(formData.get("postId") ?? ""), workspaceId: context.workspaceId, status: "scheduled" },
    data: { status: "draft" },
  });
  if (res.count === 0) return { error: "Post not found or no longer scheduled." };
  revalidatePath("/posts");
  revalidatePath("/calendar");
  return {};
}

// Move a scheduled / pending post to a new time (calendar drag-and-drop).
export async function reschedulePostAction(postId: string, scheduledIso: string): Promise<ActionResult> {
  const { context, error } = await actionContext();
  if (!context) return { error };
  if (!can(context.role, "compose")) return { error: "Your role can't reschedule posts." };
  const when = parseScheduledAt(scheduledIso);
  if (!when) return { error: "Invalid date." };
  if (when.getTime() < Date.now() - 60_000) return { error: "Can't move a post into the past." };
  const res = await prisma.post.updateMany({
    where: { id: postId, workspaceId: context.workspaceId, status: { in: ["scheduled", "pending_approval"] } },
    data: { scheduledAt: when },
  });
  if (res.count === 0) return { error: "Only scheduled or pending posts can be moved." };
  await prisma.auditLog.create({
    data: { workspaceId: context.workspaceId, userId: context.user.id, action: "post.reschedule", detail: `post=${postId} at=${when.toISOString()}` },
  });
  revalidatePath("/calendar");
  revalidatePath("/posts");
  return {};
}

export async function approvePostAction(_prev: ActionResult, formData: FormData): Promise<ActionResult> {
  const { context, error } = await actionContext();
  if (!context) return { error };
  if (!can(context.role, "approve")) return { error: "Only approvers and admins can approve posts." };
  const postId = String(formData.get("postId") ?? "");
  if (!postId) return { error: "Missing post." };
  const note = String(formData.get("note") ?? "").trim().slice(0, 1000) || null;

  const post = await prisma.post.findFirst({ where: { id: postId, workspaceId: context.workspaceId } });
  if (!post) return { error: "Post not found." };

  // Claim the transition so a double-click or a concurrent approver can't publish twice.
  const future = !!post.scheduledAt && post.scheduledAt.getTime() > Date.now();
  const claim = await prisma.post.updateMany({
    where: { id: post.id, status: "pending_approval" },
    data: { status: future ? "scheduled" : "publishing" },
  });
  if (claim.count === 0) return { error: "This post is no longer awaiting approval." };

  await prisma.approval.updateMany({
    where: { postId: post.id, status: "pending" },
    data: { status: "approved", decidedById: context.user.id, note },
  });
  await notifyPostDecision({ postId: post.id, approved: true, deciderId: context.user.id, note });

  if (!future) await publishPost(post.id, { actorId: context.user.id });
  revalidatePath("/posts");
  return {};
}

export async function rejectPostAction(_prev: ActionResult, formData: FormData): Promise<ActionResult> {
  const { context, error } = await actionContext();
  if (!context) return { error };
  if (!can(context.role, "approve")) return { error: "Only approvers and admins can reject posts." };
  const postId = String(formData.get("postId") ?? "");
  if (!postId) return { error: "Missing post." };
  const note = String(formData.get("note") ?? "").trim().slice(0, 1000) || null;

  const claim = await prisma.post.updateMany({
    where: { id: postId, workspaceId: context.workspaceId, status: "pending_approval" },
    data: { status: "draft" },
  });
  if (claim.count === 0) return { error: "Post not found or no longer awaiting approval." };

  await prisma.approval.updateMany({
    where: { postId, status: "pending" },
    data: { status: "rejected", decidedById: context.user.id, note },
  });
  await notifyPostDecision({ postId, approved: false, deciderId: context.user.id, note });
  revalidatePath("/posts");
  return {};
}

export async function publishNowAction(_prev: ActionResult, formData: FormData): Promise<ActionResult> {
  const { context, error } = await actionContext();
  if (!context) return { error };
  if (!can(context.role, "compose")) return { error: "Your role can't publish posts." };
  const postId = String(formData.get("postId") ?? "");
  if (!postId) return { error: "Missing post." };

  const post = await prisma.post.findFirst({
    where: { id: postId, workspaceId: context.workspaceId },
    include: { approvals: true, _count: { select: { targets: true } } },
  });
  if (!post) return { error: "Post not found." };
  if (post._count.targets === 0) return { error: "This draft has no accounts selected — edit it first." };

  // Claim: only a post in this workspace, in a publishable state, and not already
  // being published by someone else (or the scheduler) moves to "publishing".
  const claim = await prisma.post.updateMany({
    where: { id: postId, workspaceId: context.workspaceId, status: { in: [...PUBLISHABLE_STATUSES] } },
    data: { status: "publishing" },
  });
  if (claim.count === 0) return { error: "Post not found, or it's already publishing or awaiting approval." };

  const res = await publishPost(postId, { actorId: context.user.id });
  revalidatePath("/posts");
  return res.failed ? { error: `${res.failed} target(s) failed — see details below.` } : {};
}
