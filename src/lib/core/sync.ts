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
import { InboxPartialError, type AdapterAccount } from "@/lib/adapters/types";
import type { InboxMessage } from "@/lib/shared/types";
import { logger } from "@/lib/log";

const log = logger("sync");

function intervalFromEnv(name: string, fallbackMs: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallbackMs;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : fallbackMs;
}

// 0 disables the background job.
export const INBOX_SYNC_INTERVAL_MS = intervalFromEnv("INBOX_SYNC_INTERVAL_MS", 10 * 60_000);
export const METRICS_SYNC_INTERVAL_MS = intervalFromEnv("METRICS_SYNC_INTERVAL_MS", 6 * 60 * 60_000);

export function adapterAccount(acct: SocialAccount): AdapterAccount {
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

// Store new inbox messages for an account (existing ones are skipped). A new message
// joins its conversation's assignee and, being unresolved, reopens it. Used by the
// polling sync and by real-time sources (Twitch chat).
export async function saveInboxItems(acct: Pick<SocialAccount, "id" | "network">, items: InboxMessage[]): Promise<void> {
  for (const item of items) {
    const where = { socialAccountId_externalId: { socialAccountId: acct.id, externalId: item.externalId } };
    if (await prisma.inboxItem.findUnique({ where, select: { id: true } })) continue; // already have it
    const threadKey = item.threadKey || item.externalId;
    // A new message joins its conversation: same assignee, and (being unresolved)
    // it reopens a resolved thread.
    const assigned = await prisma.inboxItem.findFirst({
      where: { socialAccountId: acct.id, threadKey, assignedToId: { not: null } },
      orderBy: { createdAt: "desc" },
      select: { assignedToId: true },
    });
    await prisma.inboxItem.upsert({
      where,
      create: {
        socialAccountId: acct.id,
        network: acct.network,
        kind: item.kind,
        externalId: item.externalId,
        threadKey,
        assignedToId: assigned?.assignedToId ?? null,
        author: item.author,
        body: item.body,
        permalink: item.permalink,
        createdAt: item.createdAt,
      },
      update: {},
    });
  }
}

// Pull new comments/mentions/DMs for one account. Returns how many items it saw.
export async function syncInboxForAccount(acct: SocialAccount): Promise<number> {
  const adapter = getAdapter(acct.network as Network);
  const cap = adapter.capabilities();
  if (!cap.inbox.comments && !cap.inbox.mentions && !cap.inbox.dms) return 0;
  const save = (items: InboxMessage[]) => saveInboxItems(acct, items);
  try {
    const items = await adapter.fetchInbox(adapterAccount(acct));
    await save(items);
    await prisma.socialAccount.update({ where: { id: acct.id }, data: { inboxSyncedAt: new Date(), syncError: null } });
    return items.length;
  } catch (err) {
    if (err instanceof InboxPartialError) {
      await save(err.items);
      await prisma.socialAccount.update({
        where: { id: acct.id },
        data: { inboxSyncedAt: new Date(), syncError: `Inbox sync: ${err.message}` },
      });
      return err.items.length;
    }
    await prisma.socialAccount.update({
      where: { id: acct.id },
      data: { inboxSyncedAt: new Date(), syncError: `Inbox sync: ${errorText(err)}` },
    });
    throw err;
  }
}

export const POST_METRICS_WINDOW_DAYS = 30;
const POST_METRICS_MAX = 100;

// Refresh engagement on this account's recently published posts (if the network exposes it).
async function collectPostMetrics(acct: SocialAccount, account: AdapterAccount): Promise<number> {
  const adapter = getAdapter(acct.network as Network);
  if (!adapter.fetchPostMetrics) return 0;
  const since = new Date(Date.now() - POST_METRICS_WINDOW_DAYS * 24 * 60 * 60_000);
  const targets = await prisma.postTarget.findMany({
    where: { socialAccountId: acct.id, status: "published", externalPostId: { not: null }, publishedAt: { gte: since } },
    orderBy: { publishedAt: "desc" },
    take: POST_METRICS_MAX,
    select: { id: true, externalPostId: true },
  });
  if (targets.length === 0) return 0;
  const stats = await adapter.fetchPostMetrics(account, targets.map((t) => t.externalPostId!));
  const now = new Date();
  let updated = 0;
  for (const t of targets) {
    const e = stats[t.externalPostId!];
    if (!e) continue;
    await prisma.postTarget.update({
      where: { id: t.id },
      data: { likes: e.likes ?? null, replies: e.replies ?? null, reposts: e.reposts ?? null, views: e.views ?? null, metricsAt: now },
    });
    updated++;
  }
  return updated;
}

// Record one metrics datapoint set for one account, and refresh its posts' engagement.
export async function collectMetricsForAccount(acct: SocialAccount): Promise<number> {
  const adapter = getAdapter(acct.network as Network);
  if (!adapter.capabilities().analytics) return 0;
  try {
    const account = adapterAccount(acct);
    const points = await adapter.fetchMetrics(account);
    if (points.length) {
      await prisma.metric.createMany({
        data: points.map((p) => ({ socialAccountId: acct.id, kind: p.kind, value: p.value })),
      });
    }
    await collectPostMetrics(acct, account);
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
      log.error(`${job} failed`, { account: `${acct.network}:${acct.handle}`, err });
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
      log.warn(`background ${job} failed`, { account: `${acct.network}:${acct.handle}`, error: errorText(err) });
    }
  }
  return ran;
}
