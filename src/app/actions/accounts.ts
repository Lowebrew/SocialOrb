"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/db/client";
import { getAdapter } from "@/lib/adapters";
import { decryptCreds, encryptCreds } from "@/lib/crypto/tokens";
import { blueskyOAuthClient, forgetBlueskySession, isBlueskyOAuthEnabled } from "@/lib/adapters/bluesky-oauth";
import { can } from "@/lib/auth/permissions";
import { actionContext } from "@/lib/auth/workspace";
import type { ActionResult, Network } from "@/lib/shared/types";
import { NETWORKS } from "@/lib/shared/types";

export async function connectAccountAction(_prev: unknown, formData: FormData): Promise<ActionResult> {
  const { context, error } = await actionContext();
  if (!context) return { error };
  if (!can(context.role, "manage_accounts")) return { error: "Only admins can connect accounts." };

  const network = String(formData.get("network") ?? "") as Network;
  const handle = String(formData.get("handle") ?? "").trim();
  const secret = String(formData.get("secret") ?? "").trim();

  if (!NETWORKS.includes(network)) return { error: "Unknown network." };
  if (!handle) return { error: "A handle/username is required." };

  const adapter = getAdapter(network);
  try {
    const result = await adapter.connect({ handle, secret });
    const data = {
      externalId: result.externalId,
      displayName: result.displayName,
      handle: result.handle,
      encryptedCreds: encryptCreds(result.creds),
      status: "connected",
      capabilitiesJson: JSON.stringify(adapter.capabilities()),
    };

    // Reconnecting an account this workspace already has refreshes its credentials
    // instead of creating a duplicate.
    const existing = await prisma.socialAccount.findFirst({
      where: {
        workspaceId: context.workspaceId,
        network,
        ...(result.externalId ? { externalId: result.externalId } : { handle: result.handle }),
      },
    });
    if (existing) {
      await prisma.socialAccount.update({ where: { id: existing.id }, data });
    } else {
      await prisma.socialAccount.create({ data: { ...data, workspaceId: context.workspaceId, network } });
    }

    await prisma.auditLog.create({
      data: {
        workspaceId: context.workspaceId, userId: context.user.id,
        action: existing ? "account.reconnect" : "account.connect",
        detail: `${network}:${result.handle}`,
      },
    });
    revalidatePath("/accounts");
    revalidatePath("/compose");
    return { ok: `${existing ? "Reconnected" : "Connected"} ${result.displayName} (${network}).` };
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Failed to connect account." };
  }
}

export async function disconnectAccountAction(_prev: ActionResult, formData: FormData): Promise<ActionResult> {
  const { context, error } = await actionContext();
  if (!context) return { error };
  if (!can(context.role, "manage_accounts")) return { error: "Only admins can disconnect accounts." };

  const id = String(formData.get("id") ?? "");
  if (!id) return { error: "Missing account." };

  const account = await prisma.socialAccount.findFirst({
    where: { id, workspaceId: context.workspaceId, status: { not: "disconnected" } },
  });
  if (!account) return { error: "Account not found." };

  // Soft-disconnect: wipe credentials and the network data we synced (inbox,
  // metrics), but keep the account row so post history and per-network delivery
  // records survive. Reconnecting the same account revives this row.
  await prisma.$transaction([
    prisma.inboxItem.deleteMany({ where: { socialAccountId: account.id } }),
    prisma.metric.deleteMany({ where: { socialAccountId: account.id } }),
    prisma.socialAccount.update({
      where: { id: account.id },
      data: { status: "disconnected", encryptedCreds: null },
    }),
  ]);
  await prisma.auditLog.create({
    data: { workspaceId: context.workspaceId, userId: context.user.id, action: "account.disconnect", detail: `${account.network}:${account.handle}` },
  });
  // Bluesky OAuth: end the session too — unless the same Bluesky account is still
  // connected in another workspace (sessions are per Bluesky account).
  if (account.network === "bluesky" && account.externalId && decryptCreds(account.encryptedCreds).oauth === "1") {
    const stillUsed = await prisma.socialAccount.count({ where: { network: "bluesky", externalId: account.externalId, status: "connected" } });
    if (!stillUsed) {
      if (isBlueskyOAuthEnabled()) await (await blueskyOAuthClient()).revoke(account.externalId).catch(() => {});
      await forgetBlueskySession(account.externalId);
    }
  }
  revalidatePath("/accounts");
  revalidatePath("/compose");
  return {};
}
