// Scheduler. In the prototype (no Redis) this is a DB poller. Each tick:
//   1. publishes scheduled posts that are due,
//   2. retries failed post targets whose backoff has elapsed,
//   3. runs background inbox + metrics sync for stale accounts.
// Every step claims its work with a conditional DB update, so multiple web/worker
// processes can poll concurrently without double-posting or double-syncing.
// In production this maps to BullMQ jobs — the core calls stay the same.

import { prisma } from "@/lib/db/client";
import { publishPost } from "./publish";
import { runBackgroundSync } from "./sync";
import { deliverDueEmails } from "@/lib/notify/outbox";
import { startTwitchChat } from "./twitch-chat";
import { logger } from "@/lib/log";

const log = logger("scheduler");

export async function runDueScheduledPosts(now: Date = new Date()): Promise<string[]> {
  const due = await prisma.post.findMany({
    where: { status: "scheduled", scheduledAt: { lte: now } },
    select: { id: true },
  });
  const publishedIds: string[] = [];
  for (const { id } of due) {
    // Claim the post atomically: only the process whose conditional update flips
    // scheduled -> publishing gets to publish it, so multiple web/worker
    // instances polling at once can't double-post.
    const claim = await prisma.post.updateMany({
      where: { id, status: "scheduled" },
      data: { status: "publishing" },
    });
    if (claim.count === 0) continue;
    try {
      await publishPost(id);
      publishedIds.push(id);
    } catch (err) {
      log.error("failed to publish", { postId: id, err });
    }
  }
  return publishedIds;
}

// Re-attempt failed targets whose automatic retry is due.
export async function runDueRetries(now: Date = new Date()): Promise<string[]> {
  const hasDueTarget = { targets: { some: { status: "failed", nextAttemptAt: { lte: now } } } };
  const due = await prisma.post.findMany({
    where: { status: { in: ["partial", "failed"] }, ...hasDueTarget },
    select: { id: true },
  });
  const retried: string[] = [];
  for (const { id } of due) {
    // Claim only while a retry is still due, so a post another worker just
    // finished retrying isn't picked up again.
    const claim = await prisma.post.updateMany({
      where: { id, status: { in: ["partial", "failed"] }, ...hasDueTarget },
      data: { status: "publishing" },
    });
    if (claim.count === 0) continue;
    try {
      await publishPost(id, { mode: "due", now });
      retried.push(id);
    } catch (err) {
      log.error("retry failed", { postId: id, err });
    }
  }
  return retried;
}

export async function runSchedulerTick(now: Date = new Date()): Promise<void> {
  const published = await runDueScheduledPosts(now);
  if (published.length) log.info("published scheduled posts", { count: published.length });
  const retried = await runDueRetries(now);
  if (retried.length) log.info("retried posts", { count: retried.length });
  const inbox = await runBackgroundSync("inbox", now);
  const metrics = await runBackgroundSync("metrics", now);
  if (inbox || metrics) log.info("background sync", { inboxAccounts: inbox, metricsAccounts: metrics });
  const emailed = await deliverDueEmails(now);
  if (emailed) log.info("sent emails", { count: emailed });
}

let started = false;
let running = false;

// Starts an in-process poll loop. Guarded so dev HMR / multiple imports don't stack
// timers, and so a slow tick (e.g. a video upload) never overlaps the next one.
// For production, prefer running `npm run worker` as a separate process.
export function startScheduler(intervalMs = 15_000): void {
  const g = globalThis as unknown as { __soScheduler?: boolean };
  if (started || g.__soScheduler) return;
  started = true;
  g.__soScheduler = true;
  log.info("polling", { intervalMs });
  startTwitchChat(); // real-time Twitch chat → inbox (no-op unless Twitch is configured)
  setInterval(() => {
    if (running) return;
    running = true;
    runSchedulerTick()
      .catch((err) => log.error("tick error", { err }))
      .finally(() => {
        running = false;
      });
  }, intervalMs);
}
