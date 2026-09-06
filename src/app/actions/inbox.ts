"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/db/client";
import { getAdapter } from "@/lib/adapters";
import { decryptCreds } from "@/lib/crypto/tokens";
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
