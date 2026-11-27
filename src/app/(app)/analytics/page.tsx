import { prisma } from "@/lib/db/client";
import type { Network } from "@/lib/shared/types";
import { requirePageContext } from "@/lib/auth/workspace";
import { NetChip } from "../_components/NetChip";
import { ActionForm, SubmitButton } from "../_components/ActionForm";
import { refreshMetricsAction } from "@/app/actions/analytics";

export default async function AnalyticsPage() {
  const { workspaceId } = await requirePageContext();
  const accounts = await prisma.socialAccount.findMany({
    where: { workspaceId, status: "connected" },
    include: { metrics: { orderBy: { capturedAt: "desc" } } },
    orderBy: { createdAt: "asc" },
  });

  function latest(metrics: { kind: string; value: number }[], kind: string) {
    return metrics.find((m) => m.kind === kind)?.value ?? null;
  }

  const totalFollowers = accounts.reduce((sum, a) => sum + (latest(a.metrics, "followers") ?? 0), 0);

  return (
    <>
      <div className="pagehead">
        <div className="spread">
          <div>
            <h1>Analytics</h1>
            <p>Normalized metrics per account. Honest about what each network exposes.</p>
          </div>
          <ActionForm action={refreshMetricsAction} showOk style={{ textAlign: "right" }}>
            <SubmitButton pendingText="Refreshing…">Refresh metrics</SubmitButton>
          </ActionForm>
        </div>
      </div>

      <div className="grid cols-3" style={{ marginBottom: 20 }}>
        <div className="card stat"><div className="num">{totalFollowers.toLocaleString()}</div><div className="label">Total followers (tracked)</div></div>
        <div className="card stat"><div className="num">{accounts.length}</div><div className="label">Accounts tracked</div></div>
        <div className="card stat"><div className="num">{accounts.reduce((s, a) => s + a.metrics.length, 0)}</div><div className="label">Datapoints collected</div></div>
      </div>

      <div className="card">
        <h2>Per-account</h2>
        {accounts.length === 0 ? (
          <p className="muted">No accounts connected.</p>
        ) : (
          <table>
            <thead>
              <tr><th>Network</th><th>Account</th><th>Followers</th><th>Posts</th><th>Analytics?</th></tr>
            </thead>
            <tbody>
              {accounts.map((a) => {
                const followers = latest(a.metrics, "followers");
                const posts = latest(a.metrics, "posts");
                const supported = JSON.parse(a.capabilitiesJson).analytics as boolean;
                return (
                  <tr key={a.id}>
                    <td><NetChip network={a.network as Network} /></td>
                    <td>@{a.handle}</td>
                    <td>{followers != null ? followers.toLocaleString() : <span className="muted">—</span>}</td>
                    <td>{posts != null ? posts.toLocaleString() : <span className="muted">—</span>}</td>
                    <td>{supported ? <span className="pill ok">yes</span> : <span className="pill muted">no (paid tier)</span>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        <p className="muted" style={{ fontSize: 12, marginTop: 12 }}>
          Bluesky returns real followers/posts. Stub networks generate sample values. X shows no
          analytics (requires a paid API tier).
        </p>
      </div>
    </>
  );
}
