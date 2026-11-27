import Link from "next/link";
import { prisma } from "@/lib/db/client";
import { NetChip } from "../_components/NetChip";
import type { Network } from "@/lib/shared/types";
import { requirePageContext } from "@/lib/auth/workspace";
import { postStatusLabel, postStatusTone } from "@/lib/core/post-status";
import { countThreads } from "@/lib/core/inbox-threads";
import { truncate } from "@/lib/shared/text";
import { allNetworks, isLive, NETWORK_META } from "@/lib/adapters";

export default async function DashboardPage() {
  const { workspaceId } = await requirePageContext();
  const [accounts, scheduled, pending, published, unread, recent] = await Promise.all([
    prisma.socialAccount.count({ where: { workspaceId, status: "connected" } }),
    prisma.post.count({ where: { workspaceId, status: "scheduled" } }),
    prisma.post.count({ where: { workspaceId, status: "pending_approval" } }),
    prisma.post.count({ where: { workspaceId, status: { in: ["published", "partial"] } } }),
    countThreads({ isRead: false, account: { workspaceId } }),
    prisma.post.findMany({
      where: { workspaceId },
      orderBy: { createdAt: "desc" },
      take: 6,
      include: { targets: { include: { account: true } } },
    }),
  ]);

  const stats = [
    { label: "Connected accounts", num: accounts },
    { label: "Scheduled", num: scheduled },
    { label: "Awaiting approval", num: pending },
    { label: "Published", num: published },
    { label: "Unread conversations", num: unread },
  ];

  // Which integrations run against the real APIs here (the rest are placeholders).
  const live = allNetworks().filter((n) => isLive(n)).map((n) => NETWORK_META[n].label);
  const placeholder = allNetworks().filter((n) => !isLive(n)).map((n) => NETWORK_META[n].label);

  return (
    <>
      <div className="pagehead">
        <h1>Dashboard</h1>
        <p>Everything across your networks, in one place.</p>
      </div>

      <div className="grid cols-4" style={{ marginBottom: 24 }}>
        {stats.slice(0, 4).map((s) => (
          <div key={s.label} className="card stat">
            <div className="num">{s.num}</div>
            <div className="label">{s.label}</div>
          </div>
        ))}
      </div>

      <div className="grid cols-2">
        <div className="card">
          <div className="spread" style={{ marginBottom: 12 }}>
            <h2 style={{ margin: 0 }}>Recent posts</h2>
            <Link href="/posts">View all →</Link>
          </div>
          {recent.length === 0 ? (
            <p className="muted">
              No posts yet. <Link href="/compose">Compose your first →</Link>
            </p>
          ) : (
            <table>
              <tbody>
                {recent.map((p) => (
                  <tr key={p.id}>
                    <td style={{ maxWidth: 260 }}>{truncate(p.body, 70)}</td>
                    <td>
                      <div className="row" style={{ flexWrap: "wrap", gap: 4 }}>
                        {p.targets.map((t) => (
                          <NetChip key={t.id} network={t.account.network as Network} />
                        ))}
                      </div>
                    </td>
                    <td><StatusPill status={p.status} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        <div className="card">
          <h2>Quick actions</h2>
          <div className="row" style={{ flexWrap: "wrap" }}>
            <Link className="btn" href="/compose">Compose a post</Link>
            <Link className="btn secondary" href="/accounts">Connect an account</Link>
            <Link className="btn secondary" href="/inbox">Check inbox</Link>
          </div>
          <div className="notice" style={{ marginTop: 18 }}>
            <strong>Networks on this server:</strong>{" "}
            {live.length ? <>live: {live.join(", ")}.</> : "none live yet."}
            {placeholder.length > 0 && (
              <>
                {" "}Placeholder until configured: {placeholder.join(", ")}.{" "}
                <Link href="/accounts">See Accounts →</Link>
              </>
            )}
          </div>
        </div>
      </div>
    </>
  );
}

function StatusPill({ status }: { status: string }) {
  return <span className={`pill ${postStatusTone(status)}`}>{postStatusLabel(status)}</span>;
}
