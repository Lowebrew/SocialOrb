"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/db/client";
import { can } from "@/lib/auth/permissions";
import { actionContext } from "@/lib/auth/workspace";
import { getAdapter } from "@/lib/adapters";
import { publishPost } from "@/lib/core/publish";
import { PUBLISHABLE_STATUSES } from "@/lib/core/post-status";
import type { ActionResult, MediaDescriptor, Network } from "@/lib/shared/types";
import { deleteMedia, MAX_IMAGES_PER_POST, saveImage } from "@/lib/media/store";
import { formatDateTime, parseScheduledAt } from "@/lib/time";
import { getViewerTimeZone } from "@/lib/viewer-time-zone";

export async function createPostAction(_prev: unknown, formData: FormData): Promise<ActionResult> {
  const { context, error } = await actionContext();
  if (!context) return { error };
  if (!can(context.role, "compose")) return { error: "Your role can't create posts (viewer is read-only)." };

  const body = String(formData.get("body") ?? "").trim();
  const mode = String(formData.get("mode") ?? "publish"); // publish | schedule | approval
  const scheduledRaw = String(formData.get("scheduledAt") ?? "").trim();
  const accountIds = [...new Set(formData.getAll("accountIds").map(String).filter(Boolean))];

  if (!body) return { error: "Post body cannot be empty." };
  if (accountIds.length === 0) return { error: "Select at least one account to post to." };

  // Only connected accounts in the caller's workspace may be targeted.
  const accounts = await prisma.socialAccount.findMany({
    where: { id: { in: accountIds }, workspaceId: context.workspaceId, status: "connected" },
  });
  if (accounts.length !== accountIds.length) {
    return { error: "One or more selected accounts aren't available in this workspace." };
  }

  const images = formData.getAll("images").filter((f): f is File => f instanceof File && f.size > 0);
  const alts = formData.getAll("imageAlt").map((a) => String(a).trim().slice(0, 1000));
  if (images.length > MAX_IMAGES_PER_POST) return { error: `Attach at most ${MAX_IMAGES_PER_POST} images.` };

  // Enforce the tightest character and image limits among the selected networks.
  // (Networks with maxMedia 0 just post without the images — the composer says so.)
  for (const acct of accounts) {
    const cap = getAdapter(acct.network as Network).capabilities();
    if (body.length > cap.limits.maxChars) {
      return { error: `Post is too long for ${acct.network} (max ${cap.limits.maxChars} chars).` };
    }
    if (cap.limits.maxMedia > 0 && images.length > cap.limits.maxMedia) {
      return { error: `${acct.network} allows at most ${cap.limits.maxMedia} image(s) per post.` };
    }
  }

  // Network-specific extras. Reddit requires a subreddit + title; Instagram an image.
  const config: Record<string, Record<string, string>> = {};
  if (accounts.some((a) => a.network === "reddit")) {
    const subreddit = String(formData.get("redditSubreddit") ?? "").trim();
    const title = String(formData.get("redditTitle") ?? "").trim();
    if (!subreddit || !title) {
      return { error: "Reddit is selected — a subreddit and a title are required." };
    }
    config.reddit = { subreddit, title };
  }
  if (accounts.some((a) => a.network === "instagram")) {
    // Instagram needs media: an uploaded image, or (legacy) a public image URL.
    const imageUrl = String(formData.get("instagramImageUrl") ?? "").trim();
    if (!imageUrl && images.length === 0) {
      return { error: "Instagram is selected — attach an image (Instagram has no text-only posts)." };
    }
    if (imageUrl) config.instagram = { imageUrl };
  }

  const youtube = accounts.some((a) => a.network === "youtube");
  const tiktok = accounts.some((a) => a.network === "tiktok");
  if (youtube || tiktok) {
    const videoUrl = String(formData.get("videoUrl") ?? "").trim();
    const which = [youtube && "YouTube", tiktok && "TikTok"].filter(Boolean).join(" and ");
    if (!videoUrl) return { error: `${which} ${youtube && tiktok ? "are" : "is"} selected — a video URL is required (video-only networks).` };
    let parsed: URL | null = null;
    try {
      parsed = new URL(videoUrl);
    } catch {}
    if (!parsed || parsed.protocol !== "https:") return { error: "The video URL must be a valid https:// link." };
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

  let scheduledAt: Date | null = null;
  if (mode === "schedule") {
    if (!scheduledRaw) return { error: "Pick a date/time to schedule." };
    scheduledAt = parseScheduledAt(scheduledRaw);
    if (!scheduledAt) return { error: "Invalid schedule date." };
    if (scheduledAt.getTime() < Date.now() - 60_000) return { error: "Pick a time in the future." };
  }

  const status = mode === "approval" ? "pending_approval" : mode === "schedule" ? "scheduled" : "publishing";

  // Store images last, once everything else has validated; clean up if anything fails.
  const media: MediaDescriptor[] = [];
  let post;
  try {
    for (const [i, file] of images.entries()) {
      const stored = await saveImage(file, { workspaceId: context.workspaceId, userId: context.user.id });
      media.push({ assetId: stored.id, mime: stored.mime, width: stored.width, height: stored.height, alt: alts[i] || undefined });
    }
    post = await prisma.post.create({
      data: {
        workspaceId: context.workspaceId,
        authorId: context.user.id,
        body,
        mediaJson: JSON.stringify(media),
        configJson: JSON.stringify(config),
        status,
        scheduledAt,
        targets: { create: accounts.map((a) => ({ socialAccountId: a.id })) },
      },
    });
  } catch (err) {
    await deleteMedia(media.map((m) => m.assetId)).catch(() => {});
    return { error: err instanceof Error ? err.message : "Couldn't save the post." };
  }

  if (mode === "approval") {
    await prisma.approval.create({ data: { postId: post.id, requestedById: context.user.id } });
    revalidatePath("/posts");
    return { ok: "Post submitted for approval." };
  }

  if (mode === "schedule") {
    revalidatePath("/posts");
    return { ok: `Scheduled for ${formatDateTime(scheduledAt!, await getViewerTimeZone())}.` };
  }

  // publish now
  const res = await publishPost(post.id);
  revalidatePath("/posts");
  return { ok: `Published to ${res.published} account(s)${res.failed ? `, ${res.failed} failed` : ""}.` };
}

export async function approvePostAction(_prev: ActionResult, formData: FormData): Promise<ActionResult> {
  const { context, error } = await actionContext();
  if (!context) return { error };
  if (!can(context.role, "approve")) return { error: "Only approvers and admins can approve posts." };
  const postId = String(formData.get("postId") ?? "");
  if (!postId) return { error: "Missing post." };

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
    data: { status: "approved", decidedById: context.user.id },
  });

  if (!future) await publishPost(post.id);
  revalidatePath("/posts");
  return {};
}

export async function rejectPostAction(_prev: ActionResult, formData: FormData): Promise<ActionResult> {
  const { context, error } = await actionContext();
  if (!context) return { error };
  if (!can(context.role, "approve")) return { error: "Only approvers and admins can reject posts." };
  const postId = String(formData.get("postId") ?? "");
  if (!postId) return { error: "Missing post." };

  const claim = await prisma.post.updateMany({
    where: { id: postId, workspaceId: context.workspaceId, status: "pending_approval" },
    data: { status: "draft" },
  });
  if (claim.count === 0) return { error: "Post not found or no longer awaiting approval." };

  await prisma.approval.updateMany({
    where: { postId, status: "pending" },
    data: { status: "rejected", decidedById: context.user.id },
  });
  revalidatePath("/posts");
  return {};
}

export async function publishNowAction(_prev: ActionResult, formData: FormData): Promise<ActionResult> {
  const { context, error } = await actionContext();
  if (!context) return { error };
  if (!can(context.role, "compose")) return { error: "Your role can't publish posts." };
  const postId = String(formData.get("postId") ?? "");
  if (!postId) return { error: "Missing post." };

  // Claim: only a post in this workspace, in a publishable state, and not already
  // being published by someone else (or the scheduler) moves to "publishing".
  const claim = await prisma.post.updateMany({
    where: { id: postId, workspaceId: context.workspaceId, status: { in: [...PUBLISHABLE_STATUSES] } },
    data: { status: "publishing" },
  });
  if (claim.count === 0) return { error: "Post not found, or it's already publishing or awaiting approval." };

  const res = await publishPost(postId);
  revalidatePath("/posts");
  return res.failed ? { error: `${res.failed} target(s) failed — see details below.` } : {};
}
