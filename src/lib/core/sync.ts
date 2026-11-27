// Inbox and metrics collection, shared by the manual "Sync now" / "Refresh
// metrics" buttons and the background scheduler.
//
// Background runs claim each account with a conditional update on its
// *SyncedAt timestamp, so several web/worker processes polling at once never
// sync the same account twice in one interval (which would also duplicate
// metric datapoints).

import { prisma } from "@/lib/db/client";
import { getAdapter } from "@/lib/adapters";
import { decryptCreds } from "@/lib/crypto/tokens";
import type { Network } from "@/lib/shared/types";
import type { SocialAccount } from "@prisma/client";
import type { AdapterAccount } from "@/lib/adapters/types";

function intervalFromEnv(name: string, fallbackMs: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallbackMs;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : fallbackMs;
}

// 0 disables the background job.
export const INBOX_SYNC_INTERVAL_MS = intervalFromEnv("INBOX_SYNC_INTERVAL_MS", 10 * 60_000);
export const METRICS_SYNC_INTERVAL_MS = intervalFromEnv("METRICS_SYNC_INTERVAL_MS", 6 * 60 * 60_000);

function adapterAccount(acct: SocialAccount): AdapterAccount {
  return {
    id: acct.id,
    network: acct.network as Network,
    handle: acct.handle,
    displayName: acct.displayName,
    externalId: acct.externalId,
    creds: decryptCreds(acct.encryptedCreds),
  };
}

function errorText(err: unknown): string {
  return (err instanceof Error ? err.message : String(err)).slice(0, 500);
}

// Pull new comments/mentions/DMs for one account. Returns how many items it saw.
export async function syncInboxForAccount(acct: SocialAccount): Promise<number> {
  const adapter = getAdapter(acct.network as Network);
  const cap = adapter.capabilities();
  if (!cap.inbox.comments && !cap.inbox.mentions && !cap.inbox.dms) return 0;
  try {
    const items = await adapter.fetchInbox(adapterAccount(acct));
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
    await prisma.socialAccount.update({ where: { id: acct.id }, data: { inboxSyncedAt: new Date(), syncError: null } });
    return items.length;
  } catch (err) {
    await prisma.socialAccount.update({
      where: { id: acct.id },
      data: { inboxSyncedAt: new Date(), syncError: `Inbox sync: ${errorText(err)}` },
    });
    throw err;
  }
}

// Record one metrics datapoint set for one account.
export async function collectMetricsForAccount(acct: SocialAccount): Promise<number> {
  const adapter = getAdapter(acct.network as Network);
  if (!adapter.capabilities().analytics) return 0;
  try {
    const points = await adapter.fetchMetrics(adapterAccount(acct));
    if (points.length) {
      await prisma.metric.createMany({
        data: points.map((p) => ({ socialAccountId: acct.id, kind: p.kind, value: p.value })),
      });
    }
    await prisma.socialAccount.update({ where: { id: acct.id }, data: { metricsSyncedAt: new Date(), syncError: null } });
    return points.length;
  } catch (err) {
    await prisma.socialAccount.update({
      where: { id: acct.id },
      data: { metricsSyncedAt: new Date(), syncError: `Metrics: ${errorText(err)}` },
    });
    throw err;
  }
}

// Manual sync of every connected account in a workspace. Returns failed account labels.
export async function syncWorkspace(
  workspaceId: string,
  job: "inbox" | "metrics",
): Promise<{ failed: string[] }> {
  const accounts = await prisma.socialAccount.findMany({ where: { workspaceId, status: "connected" } });
  const failed: string[] = [];
  for (const acct of accounts) {
    try {
      if (job === "inbox") await syncInboxForAccount(acct);
      else await collectMetricsForAccount(acct);
    } catch (err) {
      console.error(`[sync] ${job} failed for ${acct.network}:${acct.handle}`, err);
      failed.push(`${acct.network}:${acct.handle}`);
    }
  }
  return { failed };
}

// Background job: sync every connected account whose last sync is older than the
// interval. Each account is claimed atomically first.
export async function runBackgroundSync(job: "inbox" | "metrics", now = new Date()): Promise<number> {
  const interval = job === "inbox" ? INBOX_SYNC_INTERVAL_MS : METRICS_SYNC_INTERVAL_MS;
  if (interval === 0) return 0;
  const field = job === "inbox" ? "inboxSyncedAt" : "metricsSyncedAt";
  const staleBefore = new Date(now.getTime() - interval);
  const stale = { OR: [{ [field]: null }, { [field]: { lt: staleBefore } }] };

  const due = await prisma.socialAccount.findMany({ where: { status: "connected", ...stale } });
  let ran = 0;
  for (const acct of due) {
    // Claim: stamp the timestamp only if it's still stale (another process may have just done it).
    const claim = await prisma.socialAccount.updateMany({
      where: { id: acct.id, status: "connected", ...stale },
      data: { [field]: now },
    });
    if (claim.count === 0) continue;
    try {
      if (job === "inbox") await syncInboxForAccount(acct);
      else await collectMetricsForAccount(acct);
      ran++;
    } catch (err) {
      console.error(`[sync] background ${job} failed for ${acct.network}:${acct.handle}:`, errorText(err));
    }
  }
  return ran;
}
