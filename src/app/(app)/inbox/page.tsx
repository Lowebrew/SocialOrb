import Link from "next/link";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db/client";
import { getAdapter } from "@/lib/adapters";
import { NETWORK_META } from "@/lib/adapters/network-meta";
import type { Network } from "@/lib/shared/types";
import { can } from "@/lib/auth/permissions";
import { requirePageContext } from "@/lib/auth/workspace";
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

  const base: Prisma.InboxItemWhereInput = { account: { workspaceId }, ...(network ? { network } : {}), ...(kind ? { kind } : {}) };
  const byView: Record<View, Prisma.InboxItemWhereInput> = {
    open: { resolvedAt: null },
    mine: { resolvedAt: null, assignedToId: user.id },
    unassigned: { resolvedAt: null, assignedToId: null },
    resolved: { resolvedAt: { not: null } },
    all: {},
  };
  const [items, counts, members, networks] = await Promise.all([
    prisma.inboxItem.findMany({
      where: { ...base, ...byView[view] },
      orderBy: { createdAt: view === "resolved" ? "desc" : "asc" }, // open work: oldest first
      include: { account: true },
      take: 100,
    }),
    Promise.all(VIEWS.map((x) => prisma.inboxItem.count({ where: { ...base, ...byView[x.v] } }))),
    prisma.workspaceMember.findMany({ where: { workspaceId, role: { not: "viewer" } }, include: { user: { select: { id: true, name: true } } } }),
    prisma.socialAccount.findMany({ where: { workspaceId }, select: { network: true }, distinct: ["network"] }),
  ]);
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
            <p>Comments, mentions, and DMs across your networks. Assign, reply, resolve. Syncs in the background.</p>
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
              {x.l} <span className="muted" style={{ marginLeft: 4 }}>{counts[i]}</span>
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

      {items.length === 0 ? (
        <div className="notice">
          {view === "open" && !network && !kind
            ? "Nothing open — all caught up. New comments, mentions and DMs arrive with the background sync (or click Sync now)."
            : "Nothing matches these filters."}
        </div>
      ) : (
        <div className="grid" style={{ gap: 12 }}>
          {items.map((it) => {
            const cap = getAdapter(it.network as Network).capabilities();
            const canReply = cap.inbox.comments || cap.inbox.mentions || cap.inbox.dms;
            const resolved = !!it.resolvedAt;
            return (
              <div key={it.id} className="card" style={{ opacity: resolved ? 0.75 : 1 }}>
                <div className="spread" style={{ flexWrap: "wrap", gap: 8 }}>
                  <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                    <NetChip network={it.network as Network} />
                    <span className={`pill ${KIND_PILL[it.kind] ?? "muted"}`}>{it.kind}</span>
                    <strong>@{it.author}</strong>
                    <span className="muted" style={{ fontSize: 12 }}>{formatDateTime(it.createdAt, tz)}</span>
                    {resolved && <span className="pill ok">resolved{nameOf(it.resolvedById) ? ` by ${nameOf(it.resolvedById)}` : ""}</span>}
                    {!resolved && it.assignedToId && (
                      <span className="pill warn">{it.assignedToId === user.id ? "assigned to you" : `assigned to ${nameOf(it.assignedToId) ?? "someone"}`}</span>
                    )}
                  </div>
                  <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
                    {it.permalink && (
                      <a href={it.permalink} target="_blank" rel="noreferrer" style={{ fontSize: 12 }}>view →</a>
                    )}
                    {canAct && !resolved && (
                      <ActionForm action={assignInboxItemAction} className="row" style={{ gap: 4 }}>
                        <input type="hidden" name="id" value={it.id} />
                        <select name="assigneeId" defaultValue={it.assignedToId ?? ""} style={{ width: "auto", padding: "3px 6px", fontSize: 12 }} aria-label="Assignee">
                          <option value="">Unassigned</option>
                          {members.map((m) => (
                            <option key={m.userId} value={m.userId}>{m.userId === user.id ? `${m.user.name} (me)` : m.user.name}</option>
                          ))}
                        </select>
                        <SubmitButton className="btn secondary small">Assign</SubmitButton>
                      </ActionForm>
                    )}
                    {canAct && !it.isRead && !resolved && (
                      <ActionForm action={markReadAction}>
                        <input type="hidden" name="id" value={it.id} />
                        <SubmitButton className="btn secondary small">Mark read</SubmitButton>
                      </ActionForm>
                    )}
                    {canAct && (
                      <ActionForm action={setInboxResolvedAction}>
                        <input type="hidden" name="id" value={it.id} />
                        <input type="hidden" name="resolve" value={resolved ? "0" : "1"} />
                        <SubmitButton className="btn secondary small">{resolved ? "Reopen" : "Resolve"}</SubmitButton>
                      </ActionForm>
                    )}
                  </div>
                </div>
                <div style={{ margin: "8px 0", fontSize: 14 }}>{it.body}</div>
                <ReplyBox
                  itemId={it.id}
                  replied={!!it.repliedAt}
                  replyText={it.replyText}
                  selfHandle={it.account.handle}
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
