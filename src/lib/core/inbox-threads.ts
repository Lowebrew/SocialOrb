// Inbox conversations. Messages sharing (account, threadKey) form one thread; the
// inbox lists threads, and triage (assign, resolve, read) applies to all of a
// thread's messages. A thread is open while any message in it is unresolved, so a
// new message (always unresolved) reopens it.

import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db/client";

export type ThreadRef = { socialAccountId: string; threadKey: string };

export const threadKeyOf = (t: ThreadRef) => `${t.socialAccountId}\u0000${t.threadKey}`;

export function threadWhere(t: ThreadRef): Prisma.InboxItemWhereInput {
  return { socialAccountId: t.socialAccountId, threadKey: t.threadKey };
}

// The thread an item belongs to, if the item is in this workspace.
export async function findThread(itemId: string, workspaceId: string): Promise<ThreadRef | null> {
  if (!itemId) return null;
  return prisma.inboxItem.findFirst({
    where: { id: itemId, account: { workspaceId } },
    select: { socialAccountId: true, threadKey: true },
  });
}

// Distinct threads with at least one message matching `where`, with the oldest
// and newest matching message time.
export async function matchingThreads(where: Prisma.InboxItemWhereInput) {
  const rows = await prisma.inboxItem.groupBy({
    by: ["socialAccountId", "threadKey"],
    where,
    _min: { createdAt: true },
    _max: { createdAt: true },
  });
  return rows.map((r) => ({
    socialAccountId: r.socialAccountId,
    threadKey: r.threadKey,
    oldest: r._min.createdAt ?? new Date(0),
    newest: r._max.createdAt ?? new Date(0),
  }));
}

export async function countThreads(where: Prisma.InboxItemWhereInput): Promise<number> {
  return (await matchingThreads(where)).length;
}
