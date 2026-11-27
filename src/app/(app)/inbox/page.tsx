import Link from "next/link";
import type { InboxItem, Prisma, SocialAccount } from "@prisma/client";
import { prisma } from "@/lib/db/client";
import { getAdapter } from "@/lib/adapters";
import { NETWORK_META } from "@/lib/adapters/network-meta";
import type { Network } from "@/lib/shared/types";
import { can } from "@/lib/auth/permissions";
import { requirePageContext } from "@/lib/auth/workspace";
import { matchingThreads, threadKeyOf, threadWhere } from "@/lib/core/inbox-threads";
import { formatDateTime } from "@/lib/time";
import { getViewerTimeZone } from "@/lib/viewer-time-zone";
import { NetChip } from "../_components/NetChip";
import { ActionForm, SubmitButton } from "../_components/ActionForm";
import { assignInboxItemAction, markReadAction, setInboxResolvedAction, syncInboxAction } from "@/app/actions/inbox";
import { ReplyBox } from "./_ReplyBox";

const KIND_PILL: Record<string, string> = { dm: "warn", mention: "ok", comment: "muted" };
const VIEWS = [
  { v: "open", l: "Open" },
  { v: "mine", l: "Assigned to me" },
  { v: "unassigned", l: "Unassigned" },
  { v: "resolved", l: "Resolved" },
  { v: "all", l: "All" },
] as const;
type View = (typeof VIEWS)[number]["v"];
const KINDS = ["comment", "mention", "dm"];
const SHOW_LAST = 6; // messages shown per conversation; older ones are summarised
const MAX_THREADS = 100;

type Message = InboxItem & { account: SocialAccount };

// "@handle" for usernames; plain names for networks that give display names
// (Facebook people, YouTube channels with spaces, …).
function authorLabel(network: string, author: string): string {
  return network === "facebook" || /\s/.test(author) ? author : `@${author}`;
}

export default async function InboxPage({
  searchParams,
}: {
  searchParams: Promise<{ view?: string; network?: string; kind?: string }>;
}) {
  const { workspaceId, role, user } = await requirePageContext();
  const tz = await getViewerTimeZone();
  const canAct = can(role, "reply");
  const sp = await searchParams;
  const view: View = (VIEWS.map((x) => x.v) as string[]).includes(sp.view ?? "") ? (sp.view as View) : "open";
  const network = sp.network && sp.network in NETWORK_META ? sp.network : null;
  const kind = sp.kind && KINDS.includes(sp.kind) ? sp.kind : null;

  // Conversations, not messages: a thread is open while any message is unresolved.
  const base: Prisma.InboxItemWhereInput = { account: { workspaceId }, ...(network ? { network } : {}), ...(kind ? { kind } : {}) };
  const unresolved = { ...base, resolvedAt: null };
  const [open, mine, unassigned, all, members, networks] = await Promise.all([
    matchingThreads(unresolved),
    matchingThreads({ ...unresolved, assignedToId: user.id }),
    matchingThreads({ ...unresolved, assignedToId: null }),
    matchingThreads(base),
    prisma.workspaceMember.findMany({ where: { workspaceId, role: { not: "viewer" } }, include: { user: { select: { id: true, name: true } } } }),
    prisma.socialAccount.findMany({ where: { workspaceId }, select: { network: true }, distinct: ["network"] }),
  ]);
  const openKeys = new Set(open.map(threadKeyOf));
  const resolved = all.filter((t) => !openKeys.has(threadKeyOf(t)));
  const byView = { open, mine, unassigned, resolved, all };
  const counts = VIEWS.map((x) => byView[x.v].length);

  // Open work: longest-waiting first. Resolved / all: most recent activity first.
  const waiting = view === "open" || view === "mine" || view === "unassigned";
  const threads = [...byView[view]]
    .sort((a, b) => (waiting ? a.oldest.getTime() - b.oldest.getTime() : b.newest.getTime() - a.newest.getTime()))
    .slice(0, MAX_THREADS);

  // Whole conversations (every message, whatever the filters matched).
  const messages: Message[] = threads.length
    ? await prisma.inboxItem.findMany({
        where: { account: { workspaceId }, OR: threads.map(threadWhere) },
        orderBy: { createdAt: "asc" },
        include: { account: true },
      })
    : [];
  const byThread = new Map<string, Message[]>();
  for (const m of messages) {
    const k = threadKeyOf(m);
    byThread.set(k, [...(byThread.get(k) ?? []), m]);
  }

  const nameOf = (id: string | null) => members.find((m) => m.userId === id)?.user.name ?? null;
  const href = (patch: Record<string, string | null>) => {
    const q = new URLSearchParams();
    const next = { view, network, kind, ...patch };
    for (const [k, v] of Object.entries(next)) if (v && !(k === "view" && v === "open")) q.set(k, v);
    const s = q.toString();
    return s ? `/inbox?${s}` : "/inbox";
  };

  return (
    <>
      <div className="pagehead">
        <div className="spread">
          <div>
            <h1>Inbox</h1>
            <p>Conversations from comments, mentions, and DMs across your networks. Assign, reply, resolve. Syncs in the background.</p>
          </div>
          <ActionForm action={syncInboxAction} showOk style={{ textAlign: "right" }}>
            <SubmitButton pendingText="Syncing…">Sync now</SubmitButton>
          </ActionForm>
        </div>
      </div>

      {/* Filters: one row above the list. */}
      <div className="spread" style={{ marginBottom: 14, gap: 8, flexWrap: "wrap" }}>
        <div className="row" style={{ gap: 6, flexWrap: "wrap" }} role="group" aria-label="View">
          {VIEWS.map((x, i) => (
            <Link key={x.v} href={href({ view: x.v })} className={`btn small ${view === x.v ? "" : "secondary"}`} aria-current={view === x.v ? "true" : undefined}>
              {x.l} <span style={{ marginLeft: 4, opacity: 0.75 }}>{counts[i]}</span>
            </Link>
          ))}
        </div>
        <div className="row" style={{ gap: 6, flexWrap: "wrap", fontSize: 12 }}>
          <span className="muted">Network:</span>
          <Link href={href({ network: null })} style={{ fontWeight: network ? 400 : 700 }}>all</Link>
          {networks.map((n) => (
            <Link key={n.network} href={href({ network: n.network })} style={{ fontWeight: network === n.network ? 700 : 400 }}>
              {NETWORK_META[n.network as Network]?.label ?? n.network}
            </Link>
          ))}
          <span className="muted" style={{ marginLeft: 8 }}>Kind:</span>
          <Link href={href({ kind: null })} style={{ fontWeight: kind ? 400 : 700 }}>all</Link>
          {KINDS.map((k) => (
            <Link key={k} href={href({ kind: k })} style={{ fontWeight: kind === k ? 700 : 400 }}>{k}</Link>
          ))}
        </div>
      </div>

      {threads.length === 0 ? (
        <div className="notice">
          {view === "open" && !network && !kind
            ? "Nothing open — all caught up. New comments, mentions and DMs arrive with the background sync (or click Sync now)."
            : "Nothing matches these filters."}
        </div>
      ) : (
        <div className="grid" style={{ gap: 12 }}>
          {threads.map((t) => {
            const msgs = byThread.get(threadKeyOf(t)) ?? [];
            const latest = msgs[msgs.length - 1];
            if (!latest) return null;
            const cap = getAdapter(latest.network as Network).capabilities();
            const canReply = cap.inbox.comments || cap.inbox.mentions || cap.inbox.dms;
            const isResolved = msgs.every((m) => m.resolvedAt);
            const unread = msgs.some((m) => !m.isRead);
            const assignee = [...msgs].reverse().find((m) => m.assignedToId)?.assignedToId ?? null;
            const resolver = isResolved ? nameOf([...msgs].reverse().find((m) => m.resolvedById)?.resolvedById ?? null) : null;
            const authors = [...new Set(msgs.map((m) => m.author))];
            const shown = msgs.slice(-SHOW_LAST);
            const hidden = msgs.length - shown.length;
            return (
              <div key={threadKeyOf(t)} className="card" style={{ opacity: isResolved ? 0.75 : 1 }}>
                <div className="spread" style={{ flexWrap: "wrap", gap: 8 }}>
                  <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                    <NetChip network={latest.network as Network} />
                    <span className={`pill ${KIND_PILL[latest.kind] ?? "muted"}`}>{latest.kind}</span>
                    <strong>{authorLabel(latest.network, authors[0])}</strong>
                    {authors.length > 1 && <span className="muted" style={{ fontSize: 12 }}>+{authors.length - 1} more</span>}
                    {msgs.length > 1 && <span className="muted" style={{ fontSize: 12 }}>{msgs.length} messages</span>}
                    <span className="muted" style={{ fontSize: 12 }}>{formatDateTime(latest.createdAt, tz)}</span>
                    {unread && !isResolved && <span className="pill warn">unread</span>}
                    {isResolved && <span className="pill ok">resolved{resolver ? ` by ${resolver}` : ""}</span>}
                    {!isResolved && assignee && (
                      <span className="pill warn">{assignee === user.id ? "assigned to you" : `assigned to ${nameOf(assignee) ?? "someone"}`}</span>
                    )}
                  </div>
                  <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
                    {canAct && !isResolved && (
                      <ActionForm action={assignInboxItemAction} className="row" style={{ gap: 4 }}>
                        <input type="hidden" name="id" value={latest.id} />
                        <select name="assigneeId" defaultValue={assignee ?? ""} style={{ width: "auto", padding: "3px 6px", fontSize: 12 }} aria-label="Assignee">
                          <option value="">Unassigned</option>
                          {members.map((m) => (
                            <option key={m.userId} value={m.userId}>{m.userId === user.id ? `${m.user.name} (me)` : m.user.name}</option>
                          ))}
                        </select>
                        <SubmitButton className="btn secondary small">Assign</SubmitButton>
                      </ActionForm>
                    )}
                    {canAct && unread && !isResolved && (
                      <ActionForm action={markReadAction}>
                        <input type="hidden" name="id" value={latest.id} />
                        <SubmitButton className="btn secondary small">Mark read</SubmitButton>
                      </ActionForm>
                    )}
                    {canAct && (
                      <ActionForm action={setInboxResolvedAction}>
                        <input type="hidden" name="id" value={latest.id} />
                        <input type="hidden" name="resolve" value={isResolved ? "0" : "1"} />
                        <SubmitButton className="btn secondary small">{isResolved ? "Reopen" : "Resolve"}</SubmitButton>
                      </ActionForm>
                    )}
                  </div>
                </div>

                <div style={{ marginTop: 8 }}>
                  {hidden > 0 && (
                    <div className="muted" style={{ fontSize: 12, marginBottom: 6 }}>
                      {hidden} earlier message{hidden === 1 ? "" : "s"}
                    </div>
                  )}
                  {shown.map((m) => (
                    <div key={m.id} style={{ marginBottom: 8 }}>
                      {msgs.length > 1 && (
                        <div className="muted" style={{ fontSize: 11 }}>
                          <strong style={{ color: "var(--text)" }}>{authorLabel(m.network, m.author)}</strong> · {formatDateTime(m.createdAt, tz)}
                          {m.permalink && (
                            <>
                              {" · "}
                              <a href={m.permalink} target="_blank" rel="noreferrer">view →</a>
                            </>
                          )}
                        </div>
                      )}
                      <div style={{ fontSize: 14 }}>
                        {m.body}
                        {msgs.length === 1 && m.permalink && (
                          <a href={m.permalink} target="_blank" rel="noreferrer" style={{ fontSize: 12, marginLeft: 8 }}>view →</a>
                        )}
                      </div>
                      {m.repliedAt && (
                        <div style={{ marginTop: 6, paddingLeft: 14, borderLeft: "2px solid var(--ok)" }}>
                          <div className="muted" style={{ fontSize: 11 }}>
                            ↳ <strong style={{ color: "var(--text)" }}>@{m.account.handle}</strong> replied
                            {nameOf(m.repliedById) ? ` (${nameOf(m.repliedById)})` : ""} · {formatDateTime(m.repliedAt, tz)}
                          </div>
                          <div style={{ fontSize: 13 }}>{m.replyText}</div>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
                <ReplyBox
                  itemId={latest.id}
                  selfHandle={latest.account.handle}
                  disabled={!canReply || !canAct}
                />
              </div>
            );
          })}
        </div>
      )}
    </>
  );
}
