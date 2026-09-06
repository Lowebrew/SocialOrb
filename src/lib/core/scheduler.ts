// Scheduler. In the prototype (no Redis) this is a DB poller: it finds posts whose
// scheduledAt is due and publishes them. In production this maps to BullMQ delayed
// jobs — the publishPost() call is identical, only the trigger changes.

import { prisma } from "@/lib/db/client";
import { publishPost } from "./publish";

export async function runDueScheduledPosts(now: Date = new Date()): Promise<string[]> {
  const due = await prisma.post.findMany({
    where: { status: "scheduled", scheduledAt: { lte: now } },
    select: { id: true },
  });
  const publishedIds: string[] = [];
  for (const { id } of due) {
    try {
      await publishPost(id);
      publishedIds.push(id);
    } catch (err) {
      console.error(`[scheduler] failed to publish ${id}:`, err);
    }
  }
  return publishedIds;
}

let started = false;

// Starts an in-process poll loop. Guarded so dev HMR / multiple imports don't stack
// timers. For production, prefer running `npm run worker` as a separate process.
export function startScheduler(intervalMs = 15_000): void {
  const g = globalThis as unknown as { __stScheduler?: boolean };
  if (started || g.__stScheduler) return;
  started = true;
  g.__stScheduler = true;
  console.log(`[scheduler] polling every ${intervalMs}ms`);
  setInterval(() => {
    runDueScheduledPosts().catch((e) => console.error("[scheduler] tick error", e));
  }, intervalMs);
}
