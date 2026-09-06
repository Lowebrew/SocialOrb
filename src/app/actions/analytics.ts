"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/db/client";
import { getAdapter } from "@/lib/adapters";
import { decryptCreds } from "@/lib/crypto/tokens";
import type { Network } from "@/lib/shared/types";

// Collect current metrics from every connected account into the time series.
export async function refreshMetricsAction(): Promise<void> {
  const accounts = await prisma.socialAccount.findMany({ where: { status: "connected" } });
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
    }
  }
  revalidatePath("/analytics");
}
