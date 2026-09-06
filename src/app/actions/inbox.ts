"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/db/client";
import { getAdapter } from "@/lib/adapters";
import { decryptCreds } from "@/lib/crypto/tokens";
import { getSessionUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/permissions";
import type { Network } from "@/lib/shared/types";

// Pull the latest inbox items across all connected accounts and upsert them.
export async function syncInboxAction(): Promise<void> {
  const accounts = await prisma.socialAccount.findMany({ where: { status: "connected" } });
  for (const acct of accounts) {
    const adapter = getAdapter(acct.network as Network);
    const cap = adapter.capabilities();
    if (!cap.inbox.comments && !cap.inbox.mentions && !cap.inbox.dms) continue;
    try {
      const items = await adapter.fetchInbox({
        id: acct.id,
        network: acct.network as Network,
        handle: acct.handle,
        displayName: acct.displayName,
        externalId: acct.externalId,
        creds: decryptCreds(acct.encryptedCreds),
      });
      for (const item of items) {
        await prisma.inboxItem.upsert({
          where: { socialAccountId_externalId: { socialAccountId: acct.id, externalId: item.externalId } },
          create: {
            socialAccountId: acct.id,
            network: acct.network,
            kind: item.kind,
            externalId: item.externalId,
            author: item.author,
            body: item.body,
            permalink: item.permalink,
            createdAt: item.createdAt,
          },
          update: {},
        });
      }
    } catch (err) {
      console.error(`[inbox] sync failed for ${acct.network}:${acct.handle}`, err);
    }
  }
  revalidatePath("/inbox");
}

export async function markReadAction(formData: FormData): Promise<void> {
  const id = String(formData.get("id") ?? "");
  if (!id) return;
  await prisma.inboxItem.update({ where: { id }, data: { isRead: true } });
  revalidatePath("/inbox");
}

// Reply to an inbox item through its network adapter, then record the sent reply
// for the inline thread view. Live for Bluesky; simulated for stub networks.
export async function replyToInboxItemAction(
  _prev: unknown,
  formData: FormData,
): Promise<{ error?: string; ok?: string }> {
  const user = await getSessionUser();
  if (!user) return { error: "Not authenticated." };
  if (!can(user.role, "reply")) return { error: "Your role can't reply (viewer is read-only)." };

  const id = String(formData.get("id") ?? "");
  const body = String(formData.get("body") ?? "").trim();
  if (!id) return { error: "Missing item." };
  if (!body) return { error: "Reply cannot be empty." };

  const item = await prisma.inboxItem.findUnique({ where: { id }, include: { account: true } });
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
      data: { replyText: body, repliedAt: new Date(), repliedById: user.id, isRead: true },
    });
    await prisma.auditLog.create({
      data: { userId: user.id, action: "inbox.reply", detail: `${item.network}:${item.externalId}` },
    });
    revalidatePath("/inbox");
    return { ok: "Reply sent." };
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Failed to send reply." };
  }
}
