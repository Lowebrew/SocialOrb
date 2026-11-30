"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/db/client";
import { getAdapter } from "@/lib/adapters";
import { decryptCreds } from "@/lib/crypto/tokens";
import { can } from "@/lib/auth/permissions";
import { syncWorkspace } from "@/lib/core/sync";
import { actionContext } from "@/lib/auth/workspace";
import { findThread, threadWhere } from "@/lib/core/inbox-threads";
import { notifyInboxAssigned } from "@/lib/notify/events";
import type { ActionResult, Network } from "@/lib/shared/types";

// Pull the latest inbox items across this workspace's connected accounts.
export async function syncInboxAction(_prev: ActionResult, _formData: FormData): Promise<ActionResult> {
  const { context, error } = await actionContext();
  if (!context) return { error };
  const { failed } = await syncWorkspace(context.workspaceId, "inbox");
  revalidatePath("/inbox");
  return failed.length ? { error: `Sync failed for ${failed.join(", ")}.` } : { ok: "Inbox synced." };
}

export async function markReadAction(_prev: ActionResult, formData: FormData): Promise<ActionResult> {
  const { context, error } = await actionContext();
  if (!context) return { error };
  if (!can(context.role, "reply")) return { error: "Your role is read-only." };
  const thread = await findThread(String(formData.get("id") ?? ""), context.workspaceId);
  if (!thread) return { error: "Inbox item not found." };
  await prisma.inboxItem.updateMany({ where: threadWhere(thread), data: { isRead: true } });
  revalidatePath("/inbox");
  return {};
}

// Reply to a conversation through its network adapter: the reply answers the
// newest message in the thread (the DM conversation, or the latest comment), is
// recorded on it for the thread view, and resolves the whole thread.
export async function replyToInboxItemAction(
  _prev: unknown,
  formData: FormData,
): Promise<ActionResult> {
  const { context, error } = await actionContext();
  if (!context) return { error };
  if (!can(context.role, "reply")) return { error: "Your role can't reply (viewer is read-only)." };

  const id = String(formData.get("id") ?? "");
  const body = String(formData.get("body") ?? "").trim();
  if (!id) return { error: "Missing item." };
  if (!body) return { error: "Reply cannot be empty." };

  const thread = await findThread(id, context.workspaceId);
  if (!thread) return { error: "Inbox item not found." };
  const item = await prisma.inboxItem.findFirstOrThrow({
    where: threadWhere(thread),
    orderBy: { createdAt: "desc" },
    include: { account: true },
  });

  const adapter = getAdapter(item.account.network as Network);
  try {
    await adapter.reply(
      {
        id: item.account.id,
        network: item.account.network as Network,
        handle: item.account.handle,
        displayName: item.account.displayName,
        externalId: item.account.externalId,
        creds: decryptCreds(item.account.encryptedCreds),
      },
      item.externalId,
      body,
    );
    const now = new Date();
    await prisma.inboxItem.update({
      where: { id: item.id },
      data: { replyText: body, repliedAt: now, repliedById: context.user.id },
    });
    // A suggested reply has served its purpose (sent as is, edited, or replaced).
    await prisma.inboxItem.updateMany({
      where: { ...threadWhere(thread), suggestedReply: { not: null } },
      data: { suggestedReply: null, suggestedReplyAt: null, suggestedReplyById: null },
    });
    // Replying deals with the conversation: all of it is read and resolved.
    await prisma.inboxItem.updateMany({ where: threadWhere(thread), data: { isRead: true } });
    await prisma.inboxItem.updateMany({
      where: { ...threadWhere(thread), resolvedAt: null },
      data: { resolvedAt: now, resolvedById: context.user.id },
    });
    await prisma.auditLog.create({
      data: { workspaceId: context.workspaceId, userId: context.user.id, action: "inbox.reply", detail: `${item.network}:${item.externalId}` },
    });
    revalidatePath("/inbox");
    return { ok: "Reply sent." };
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Failed to send reply." };
  }
}

// Assign a conversation to a member of this workspace (empty assignee = unassign).
// New messages in the thread inherit the assignee on sync.
export async function assignInboxItemAction(_prev: ActionResult, formData: FormData): Promise<ActionResult> {
  const { context, error } = await actionContext();
  if (!context) return { error };
  if (!can(context.role, "reply")) return { error: "Your role is read-only." };
  const id = String(formData.get("id") ?? "");
  const assigneeId = String(formData.get("assigneeId") ?? "");
  const thread = await findThread(id, context.workspaceId);
  if (!thread) return { error: "Inbox item not found." };

  if (assigneeId) {
    const member = await prisma.workspaceMember.findFirst({ where: { workspaceId: context.workspaceId, userId: assigneeId } });
    if (!member) return { error: "That person isn't a member of this workspace." };
  }
  await prisma.inboxItem.updateMany({ where: threadWhere(thread), data: { assignedToId: assigneeId || null } });
  await prisma.auditLog.create({
    data: { workspaceId: context.workspaceId, userId: context.user.id, action: "inbox.assign", detail: `item=${id} to=${assigneeId || "nobody"}` },
  });
  await notifyInboxAssigned({ workspaceId: context.workspaceId, assigneeId, actorId: context.user.id, itemId: id });
  revalidatePath("/inbox");
  return {};
}

// Mark a conversation resolved (dealt with) or reopen it.
export async function setInboxResolvedAction(_prev: ActionResult, formData: FormData): Promise<ActionResult> {
  const { context, error } = await actionContext();
  if (!context) return { error };
  if (!can(context.role, "reply")) return { error: "Your role is read-only." };
  const thread = await findThread(String(formData.get("id") ?? ""), context.workspaceId);
  if (!thread) return { error: "Inbox item not found." };
  const resolve = String(formData.get("resolve") ?? "1") === "1";
  if (resolve) {
    await prisma.inboxItem.updateMany({
      where: { ...threadWhere(thread), resolvedAt: null },
      data: { resolvedAt: new Date(), resolvedById: context.user.id, isRead: true },
    });
  } else {
    await prisma.inboxItem.updateMany({ where: threadWhere(thread), data: { resolvedAt: null, resolvedById: null } });
  }
  revalidatePath("/inbox");
  return {};
}
