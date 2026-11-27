"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/db/client";
import { getAdapter } from "@/lib/adapters";
import { decryptCreds } from "@/lib/crypto/tokens";
import { actionContext } from "@/lib/auth/workspace";
import type { ActionResult, Network } from "@/lib/shared/types";

// Collect current metrics from this workspace's connected accounts into the time series.
export async function refreshMetricsAction(_prev: ActionResult, _formData: FormData): Promise<ActionResult> {
  const { context, error } = await actionContext();
  if (!context) return { error };

  const accounts = await prisma.socialAccount.findMany({
    where: { workspaceId: context.workspaceId, status: "connected" },
  });
  const failed: string[] = [];
  for (const acct of accounts) {
    const adapter = getAdapter(acct.network as Network);
    if (!adapter.capabilities().analytics) continue;
    try {
      const points = await adapter.fetchMetrics({
        id: acct.id,
        network: acct.network as Network,
        handle: acct.handle,
        displayName: acct.displayName,
        externalId: acct.externalId,
        creds: decryptCreds(acct.encryptedCreds),
      });
      for (const p of points) {
        await prisma.metric.create({
          data: { socialAccountId: acct.id, kind: p.kind, value: p.value },
        });
      }
    } catch (err) {
      console.error(`[analytics] refresh failed for ${acct.network}:${acct.handle}`, err);
      failed.push(`${acct.network}:${acct.handle}`);
    }
  }
  revalidatePath("/analytics");
  return failed.length ? { error: `Refresh failed for ${failed.join(", ")}.` } : { ok: "Metrics refreshed." };
}
