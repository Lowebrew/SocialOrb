// Inbox conversations. Messages sharing (account, threadKey) form one thread; the
// inbox lists threads, and triage (assign, resolve, read) applies to all of a
// thread's messages. A thread is open while any message in it is unresolved, so a
// new message (always unresolved) reopens it.

import type { InboxItem, Prisma } from "@prisma/client";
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

export const THREAD_VIEWS = ["open", "mine", "unassigned", "resolved", "all"] as const;
export type ThreadView = (typeof THREAD_VIEWS)[number];
const MAX_THREADS = 100;

// Only the account fields a reader needs. Never the stored credentials.
export type ThreadMessage = InboxItem & { account: { handle: string } };

export interface Conversation {
  key: string;
  messages: ThreadMessage[]; // the whole thread, oldest first
  latest: ThreadMessage;
  resolved: boolean;
  unread: boolean;
  assigneeId: string | null;
  resolverId: string | null; // set only when resolved
}

// The conversations a person sees in one view of a workspace's inbox, plus how
// many each view holds. `userId` decides what "mine" means.
export async function listConversations(
  workspaceId: string,
  userId: string,
  filter: { view: ThreadView; network?: string | null; kind?: string | null; limit?: number },
): Promise<{ counts: Record<ThreadView, number>; conversations: Conversation[] }> {
  const { view, network, kind } = filter;
  // Conversations, not messages: a thread is open while any message is unresolved.
  const base: Prisma.InboxItemWhereInput = { account: { workspaceId }, ...(network ? { network } : {}), ...(kind ? { kind } : {}) };
  const unresolved = { ...base, resolvedAt: null };
  const [open, mine, unassigned, all] = await Promise.all([
    matchingThreads(unresolved),
    matchingThreads({ ...unresolved, assignedToId: userId }),
    matchingThreads({ ...unresolved, assignedToId: null }),
    matchingThreads(base),
  ]);
  const openKeys = new Set(open.map(threadKeyOf));
  const resolved = all.filter((t) => !openKeys.has(threadKeyOf(t)));
  const byView = { open, mine, unassigned, resolved, all };
  const counts = Object.fromEntries(THREAD_VIEWS.map((v) => [v, byView[v].length])) as Record<ThreadView, number>;

  // Open work: longest-waiting first. Resolved / all: most recent activity first.
  const waiting = view === "open" || view === "mine" || view === "unassigned";
  const threads = [...byView[view]]
    .sort((a, b) => (waiting ? a.oldest.getTime() - b.oldest.getTime() : b.newest.getTime() - a.newest.getTime()))
    .slice(0, filter.limit ?? MAX_THREADS);

  // Whole conversations (every message, whatever the filters matched).
  const messages: ThreadMessage[] = threads.length
    ? await prisma.inboxItem.findMany({
        where: { account: { workspaceId }, OR: threads.map(threadWhere) },
        orderBy: { createdAt: "asc" },
        include: { account: { select: { handle: true } } },
      })
    : [];
  const byThread = new Map<string, ThreadMessage[]>();
  for (const m of messages) {
    const k = threadKeyOf(m);
    byThread.set(k, [...(byThread.get(k) ?? []), m]);
  }

  const conversations: Conversation[] = [];
  for (const t of threads) {
    const key = threadKeyOf(t);
    const msgs = byThread.get(key);
    if (!msgs?.length) continue;
    const newestFirst = [...msgs].reverse();
    const isResolved = msgs.every((m) => m.resolvedAt);
    conversations.push({
      key,
      messages: msgs,
      latest: newestFirst[0],
      resolved: isResolved,
      unread: msgs.some((m) => !m.isRead),
      assigneeId: newestFirst.find((m) => m.assignedToId)?.assignedToId ?? null,
      resolverId: isResolved ? (newestFirst.find((m) => m.resolvedById)?.resolvedById ?? null) : null,
    });
  }
  return { counts, conversations };
}
