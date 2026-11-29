"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/db/client";
import { can } from "@/lib/auth/permissions";
import { actionContext, type WorkspaceContext } from "@/lib/auth/workspace";
import { publishPost } from "@/lib/core/publish";
import { notifyPostDecision } from "@/lib/notify/events";
import { PUBLISHABLE_STATUSES } from "@/lib/core/post-status";
import { createPost, parseMediaJson, updatePost, type Actor, type PostMode, type PostRequest, type SaveResult } from "@/lib/core/posts";
import type { ActionResult } from "@/lib/shared/types";
import { deleteMedia } from "@/lib/media/store";
import { formatDateTime, parseScheduledAt } from "@/lib/time";
import { getViewerTimeZone } from "@/lib/viewer-time-zone";

const actorOf = (context: WorkspaceContext): Actor => ({
  userId: context.user.id,
  workspaceId: context.workspaceId,
  role: context.role,
});

// Reads the composer form (create and edit share it). Validation is in core/posts.
function postRequest(formData: FormData): PostRequest {
  const field = (name: string) => String(formData.get(name) ?? "");
  const alts = formData.getAll("imageAlt").map(String);
  return {
    body: field("body"),
    mode: String(formData.get("mode") ?? "publish") as PostMode,
    accountIds: formData.getAll("accountIds").map(String),
    scheduledAt: field("scheduledAt"),
    redditSubreddit: field("redditSubreddit"),
    redditTitle: field("redditTitle"),
    instagramImageUrl: field("instagramImageUrl"),
    videoUrl: field("videoUrl"),
    youtubeTitle: field("youtubeTitle"),
    youtubePrivacy: String(formData.get("youtubePrivacy") ?? "public"),
    keepMedia: formData.getAll("keepMedia").map((v) => {
      const assetId = String(v);
      const alt = formData.get(`alt_${assetId}`);
      return { assetId, alt: alt === null ? undefined : String(alt) };
    }),
    newImages: formData
      .getAll("images")
      .filter((f): f is File => f instanceof File && f.size > 0)
      .map((file, i) => ({ file, alt: alts[i] })),
  };
}

// Turns a saved post into the message the composer shows.
async function saved(result: SaveResult, verb: string): Promise<ActionResult> {
  if (result.error !== undefined) return { error: result.error };
  revalidatePath("/posts");
  revalidatePath("/calendar");
  if (result.mode === "approval") return { ok: `Post ${verb} and submitted for approval.` };
  if (result.mode === "draft") return { ok: `Draft ${verb === "created" ? "saved" : verb}.` };
  if (result.mode === "schedule") {
    return { ok: `Scheduled for ${formatDateTime(result.scheduledAt, await getViewerTimeZone())}.` };
  }
  return { ok: `Published to ${result.published} account(s)${result.failed ? `, ${result.failed} failed` : ""}.` };
}

export async function createPostAction(_prev: unknown, formData: FormData): Promise<ActionResult> {
  const { context, error } = await actionContext();
  if (!context) return { error };
  return saved(await createPost(actorOf(context), postRequest(formData)), "created");
}

// Edit a post that hasn't gone out yet (draft / scheduled / pending approval / failed).
export async function updatePostAction(_prev: unknown, formData: FormData): Promise<ActionResult> {
  const { context, error } = await actionContext();
  if (!context) return { error };
  const postId = String(formData.get("postId") ?? "");
  return saved(await updatePost(actorOf(context), postId, postRequest(formData)), "updated");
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
  return wentOut ? { ok: "Removed from SocialOrb. It stays live on the networks." } : {};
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
