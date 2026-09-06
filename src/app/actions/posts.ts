"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/db/client";
import { getSessionUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/permissions";
import { getAdapter } from "@/lib/adapters";
import { publishPost } from "@/lib/core/publish";
import type { Network } from "@/lib/shared/types";

export async function createPostAction(
  _prev: unknown,
  formData: FormData,
): Promise<{ error?: string; ok?: string }> {
  const user = await getSessionUser();
  if (!user) return { error: "Not authenticated." };
  if (!can(user.role, "compose")) return { error: "Your role can't create posts (viewer is read-only)." };

  const body = String(formData.get("body") ?? "").trim();
  const mode = String(formData.get("mode") ?? "publish"); // publish | schedule | approval
  const scheduledRaw = String(formData.get("scheduledAt") ?? "").trim();
  const accountIds = formData.getAll("accountIds").map(String).filter(Boolean);

  if (!body) return { error: "Post body cannot be empty." };
  if (accountIds.length === 0) return { error: "Select at least one account to post to." };

  const accounts = await prisma.socialAccount.findMany({ where: { id: { in: accountIds } } });
  if (accounts.length === 0) return { error: "Selected accounts not found." };

  // Enforce the tightest character limit among the selected networks.
  for (const acct of accounts) {
    const cap = getAdapter(acct.network as Network).capabilities();
    if (body.length > cap.limits.maxChars) {
      return { error: `Post is too long for ${acct.network} (max ${cap.limits.maxChars} chars).` };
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
    const imageUrl = String(formData.get("instagramImageUrl") ?? "").trim();
    if (!imageUrl) {
      return { error: "Instagram is selected — an image URL is required (no text-only posts)." };
    }
    config.instagram = { imageUrl };
  }

  let scheduledAt: Date | null = null;
  if (mode === "schedule") {
    if (!scheduledRaw) return { error: "Pick a date/time to schedule." };
    scheduledAt = new Date(scheduledRaw);
    if (isNaN(scheduledAt.getTime())) return { error: "Invalid schedule date." };
  }

  const status = mode === "approval" ? "pending_approval" : mode === "schedule" ? "scheduled" : "publishing";

  const post = await prisma.post.create({
    data: {
      workspaceId: accounts[0].workspaceId,
      authorId: user.id,
      body,
      configJson: JSON.stringify(config),
      status,
      scheduledAt,
      targets: { create: accounts.map((a) => ({ socialAccountId: a.id })) },
    },
  });

  if (mode === "approval") {
    await prisma.approval.create({ data: { postId: post.id, requestedById: user.id } });
    revalidatePath("/posts");
    return { ok: "Post submitted for approval." };
  }

  if (mode === "schedule") {
    revalidatePath("/posts");
    return { ok: `Scheduled for ${scheduledAt!.toLocaleString()}.` };
  }

  // publish now
  const res = await publishPost(post.id);
  revalidatePath("/posts");
  return { ok: `Published to ${res.published} account(s)${res.failed ? `, ${res.failed} failed` : ""}.` };
}

export async function approvePostAction(formData: FormData): Promise<void> {
  const user = await getSessionUser();
  if (!user || !can(user.role, "approve")) return;
  const postId = String(formData.get("postId") ?? "");
  if (!postId) return;

  const post = await prisma.post.findUnique({ where: { id: postId } });
  if (!post) return;

  await prisma.approval.updateMany({
    where: { postId, status: "pending" },
    data: { status: "approved", decidedById: user.id },
  });

  const future = post.scheduledAt && post.scheduledAt.getTime() > Date.now();
  if (future) {
    await prisma.post.update({ where: { id: postId }, data: { status: "scheduled" } });
  } else {
    await publishPost(postId);
  }
  revalidatePath("/posts");
}

export async function rejectPostAction(formData: FormData): Promise<void> {
  const user = await getSessionUser();
  if (!user || !can(user.role, "approve")) return;
  const postId = String(formData.get("postId") ?? "");
  if (!postId) return;
  await prisma.approval.updateMany({
    where: { postId, status: "pending" },
    data: { status: "rejected", decidedById: user.id },
  });
  await prisma.post.update({ where: { id: postId }, data: { status: "draft" } });
  revalidatePath("/posts");
}

export async function publishNowAction(formData: FormData): Promise<void> {
  const user = await getSessionUser();
  if (!user || !can(user.role, "compose")) return;
  const postId = String(formData.get("postId") ?? "");
  if (!postId) return;
  await publishPost(postId);
  revalidatePath("/posts");
}
