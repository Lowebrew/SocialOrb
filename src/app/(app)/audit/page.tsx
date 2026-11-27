import Link from "next/link";
import { prisma } from "@/lib/db/client";
import { can } from "@/lib/auth/permissions";
import { requirePageContext } from "@/lib/auth/workspace";
import { formatDateTime } from "@/lib/time";
import { getViewerTimeZone } from "@/lib/viewer-time-zone";

const CATEGORIES = ["post", "account", "user", "auth", "inbox"] as const;
const PAGE = 200;

export default async function AuditPage({ searchParams }: { searchParams: Promise<{ type?: string }> }) {
  const { workspaceId, role } = await requirePageContext();
  if (!can(role, "manage_users")) {
    return (
      <>
        <div className="pagehead"><h1>Audit log</h1></div>
        <div className="notice warn">Only admins can view the audit log.</div>
      </>
    );
  }
  const tz = await getViewerTimeZone();
  const typeRaw = (await searchParams).type;
  const type = (CATEGORIES as readonly string[]).includes(typeRaw ?? "") ? typeRaw! : null;

  // This workspace's events, plus sign-in events (no workspace) of its members.
  const memberIds = (await prisma.workspaceMember.findMany({ where: { workspaceId }, select: { userId: true } })).map((m) => m.userId);
  const entries = await prisma.auditLog.findMany({
    where: {
      OR: [{ workspaceId }, { workspaceId: null, userId: { in: memberIds } }],
      ...(type ? { action: { startsWith: `${type}.` } } : {}),
    },
    orderBy: { createdAt: "desc" },
    take: PAGE,
    include: { user: { select: { name: true, email: true } } },
  });

  return (
    <>
      <div className="pagehead">
        <h1>Audit log</h1>
        <p>Who did what in this workspace — publishing, approvals, accounts, team changes and sign-ins. Latest {PAGE}.</p>
      </div>
      <div className="row" style={{ gap: 6, marginBottom: 14, flexWrap: "wrap" }} role="group" aria-label="Filter by type">
        <Link className={`btn small ${type ? "secondary" : ""}`} href="/audit">All</Link>
        {CATEGORIES.map((c) => (
          <Link key={c} className={`btn small ${type === c ? "" : "secondary"}`} href={`/audit?type=${c}`}>{c}</Link>
        ))}
      </div>
      <div className="card">
        {entries.length === 0 ? (
          <p className="muted">No events yet.</p>
        ) : (
          <table>
            <thead><tr><th>When</th><th>Who</th><th>Action</th><th>Detail</th></tr></thead>
            <tbody>
              {entries.map((e) => (
                <tr key={e.id}>
                  <td className="muted" style={{ fontSize: 12, whiteSpace: "nowrap" }}>{formatDateTime(e.createdAt, tz)}</td>
                  <td style={{ fontSize: 13 }}>{e.user ? e.user.name : <span className="muted">system</span>}</td>
                  <td><code style={{ fontSize: 12 }}>{e.action}</code></td>
                  <td className="muted" style={{ fontSize: 12, wordBreak: "break-word" }}>{e.detail}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}
