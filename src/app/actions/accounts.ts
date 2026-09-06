"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/db/client";
import { getAdapter } from "@/lib/adapters";
import { encryptCreds } from "@/lib/crypto/tokens";
import { getSessionUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/permissions";
import type { Network } from "@/lib/shared/types";
import { NETWORKS } from "@/lib/shared/types";

async function defaultWorkspaceId(): Promise<string> {
  const ws = await prisma.workspace.findFirst({ orderBy: { createdAt: "asc" } });
  if (ws) return ws.id;
  const created = await prisma.workspace.create({ data: { name: "Default Workspace" } });
  return created.id;
}

export async function connectAccountAction(
  _prev: unknown,
  formData: FormData,
): Promise<{ error?: string; ok?: string }> {
  const user = await getSessionUser();
  if (!user) return { error: "Not authenticated." };
  if (!can(user.role, "manage_accounts")) return { error: "Only admins can connect accounts." };

  const network = String(formData.get("network") ?? "") as Network;
  const handle = String(formData.get("handle") ?? "").trim();
  const secret = String(formData.get("secret") ?? "").trim();

  if (!NETWORKS.includes(network)) return { error: "Unknown network." };
  if (!handle) return { error: "A handle/username is required." };

  const adapter = getAdapter(network);
  try {
    const result = await adapter.connect({ handle, secret });
    await prisma.socialAccount.create({
      data: {
        workspaceId: await defaultWorkspaceId(),
        network,
        externalId: result.externalId,
        displayName: result.displayName,
        handle: result.handle,
        encryptedCreds: encryptCreds(result.creds),
        status: "connected",
        capabilitiesJson: JSON.stringify(adapter.capabilities()),
      },
    });
    await prisma.auditLog.create({
      data: { userId: user.id, action: "account.connect", detail: `${network}:${result.handle}` },
    });
    revalidatePath("/accounts");
    revalidatePath("/compose");
    return { ok: `Connected ${result.displayName} (${network}).` };
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Failed to connect account." };
  }
}

export async function disconnectAccountAction(formData: FormData): Promise<void> {
  const user = await getSessionUser();
  if (!user || !can(user.role, "manage_accounts")) return;
  const id = String(formData.get("id") ?? "");
  if (!id) return;
  await prisma.socialAccount.delete({ where: { id } });
  revalidatePath("/accounts");
  revalidatePath("/compose");
}
