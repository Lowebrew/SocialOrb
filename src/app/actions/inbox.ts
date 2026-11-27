"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/db/client";
import { getAdapter } from "@/lib/adapters";
import { decryptCreds } from "@/lib/crypto/tokens";
import { can } from "@/lib/auth/permissions";
import { syncWorkspace } from "@/lib/core/sync";
import { actionContext } from "@/lib/auth/workspace";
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
  const id = String(formData.get("id") ?? "");
  if (!id) return { error: "Missing item." };

  const res = await prisma.inboxItem.updateMany({
    where: { id, account: { workspaceId: context.workspaceId } },
    data: { isRead: true },
  });
  if (res.count === 0) return { error: "Inbox item not found." };
  revalidatePath("/inbox");
  return {};
}

// Reply to an inbox item through its network adapter, then record the sent reply
// for the inline thread view. Live for Bluesky; simulated for stub networks.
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

  const item = await prisma.inboxItem.findFirst({
    where: { id, account: { workspaceId: context.workspaceId } },
    include: { account: true },
  });
  if (!item) return { error: "Inbox item not found." };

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
    await prisma.inboxItem.update({
      where: { id },
      // Replying deals with the item: it's read and resolved.
      data: {
        replyText: body,
        repliedAt: new Date(),
        repliedById: context.user.id,
        isRead: true,
        resolvedAt: new Date(),
        resolvedById: context.user.id,
      },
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

// Assign an item to a member of this workspace (empty assignee = unassign).
export async function assignInboxItemAction(_prev: ActionResult, formData: FormData): Promise<ActionResult> {
  const { context, error } = await actionContext();
  if (!context) return { error };
  if (!can(context.role, "reply")) return { error: "Your role is read-only." };
  const id = String(formData.get("id") ?? "");
  const assigneeId = String(formData.get("assigneeId") ?? "");

  if (assigneeId) {
    const member = await prisma.workspaceMember.findFirst({ where: { workspaceId: context.workspaceId, userId: assigneeId } });
    if (!member) return { error: "That person isn't a member of this workspace." };
  }
  const res = await prisma.inboxItem.updateMany({
    where: { id, account: { workspaceId: context.workspaceId } },
    data: { assignedToId: assigneeId || null },
  });
  if (res.count === 0) return { error: "Inbox item not found." };
  await prisma.auditLog.create({
    data: { workspaceId: context.workspaceId, userId: context.user.id, action: "inbox.assign", detail: `item=${id} to=${assigneeId || "nobody"}` },
  });
  revalidatePath("/inbox");
  return {};
}

// Mark an item resolved (dealt with) or reopen it.
export async function setInboxResolvedAction(_prev: ActionResult, formData: FormData): Promise<ActionResult> {
  const { context, error } = await actionContext();
  if (!context) return { error };
  if (!can(context.role, "reply")) return { error: "Your role is read-only." };
  const id = String(formData.get("id") ?? "");
  const resolve = String(formData.get("resolve") ?? "1") === "1";
  const res = await prisma.inboxItem.updateMany({
    where: { id, account: { workspaceId: context.workspaceId } },
    data: resolve
      ? { resolvedAt: new Date(), resolvedById: context.user.id, isRead: true }
      : { resolvedAt: null, resolvedById: null },
  });
  if (res.count === 0) return { error: "Inbox item not found." };
  revalidatePath("/inbox");
  return {};
}
