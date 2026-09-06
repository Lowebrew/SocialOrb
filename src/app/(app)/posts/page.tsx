import { prisma } from "@/lib/db/client";
import type { Network } from "@/lib/shared/types";
import { getSessionUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/permissions";
import { NetChip } from "../_components/NetChip";
import { approvePostAction, rejectPostAction, publishNowAction } from "@/app/actions/posts";

const STATUS_PILL: Record<string, string> = {
  published: "ok",
  scheduled: "warn",
  pending_approval: "warn",
  failed: "danger",
  publishing: "muted",
  draft: "muted",
};

export default async function PostsPage() {
  const me = await getSessionUser();
  const canApprove = !!me && can(me.role, "approve");
  const canPublish = !!me && can(me.role, "compose");
  const posts = await prisma.post.findMany({
    orderBy: { createdAt: "desc" },
    include: { targets: { include: { account: true } }, author: true },
  });

  return (
    <>
      <div className="pagehead">
        <h1>Posts &amp; Approvals</h1>
        <p>Every post, its per-network delivery status, and the approval queue.</p>
      </div>

      {posts.length === 0 ? (
        <div className="notice">No posts yet. Compose one to get started.</div>
      ) : (
        <div className="card">
          <table>
            <thead>
              <tr><th>Content</th><th>Targets</th><th>Status</th><th>When</th><th>Actions</th></tr>
            </thead>
            <tbody>
              {posts.map((p) => (
                <tr key={p.id}>
                  <td style={{ maxWidth: 280 }}>
                    <div>{p.body.slice(0, 90)}{p.body.length > 90 ? "…" : ""}</div>
                    <div className="muted" style={{ fontSize: 11 }}>by {p.author.name}</div>
                  </td>
                  <td>
                    <div className="row" style={{ flexWrap: "wrap", gap: 4 }}>
                      {p.targets.map((t) => (
                        <span key={t.id} title={t.error ?? t.permalink ?? ""}>
                          <span className="net-chip" style={{ borderColor: t.status === "failed" ? "var(--danger)" : t.status === "published" ? "var(--ok)" : "var(--border)" }}>
                            <NetChip network={t.account.network as Network} />
                          </span>
                        </span>
                      ))}
                    </div>
                  </td>
                  <td><span className={`pill ${STATUS_PILL[p.status] ?? "muted"}`}>{p.status.replace("_", " ")}</span></td>
                  <td className="muted" style={{ fontSize: 12 }}>
                    {p.scheduledAt ? `⏰ ${p.scheduledAt.toLocaleString()}` : p.createdAt.toLocaleString()}
                  </td>
                  <td>
                    <div className="row" style={{ flexWrap: "wrap", gap: 6 }}>
                      {p.status === "pending_approval" && canApprove && (
                        <>
                          <form action={approvePostAction}>
                            <input type="hidden" name="postId" value={p.id} />
                            <button className="btn small" type="submit">Approve</button>
                          </form>
                          <form action={rejectPostAction}>
                            <input type="hidden" name="postId" value={p.id} />
                            <button className="btn secondary small" type="submit">Reject</button>
                          </form>
                        </>
                      )}
                      {p.status === "pending_approval" && !canApprove && (
                        <span className="muted" style={{ fontSize: 12 }}>awaiting approver</span>
                      )}
                      {(p.status === "scheduled" || p.status === "failed" || p.status === "draft") && canPublish && (
                        <form action={publishNowAction}>
                          <input type="hidden" name="postId" value={p.id} />
                          <button className="btn small" type="submit">Publish now</button>
                        </form>
                      )}
                    </div>
                    {p.targets.some((t) => t.error) && (
                      <div className="muted" style={{ fontSize: 11, marginTop: 4, color: "var(--danger)" }}>
                        {p.targets.filter((t) => t.error).map((t) => `${t.account.network}: ${t.error}`).join("; ")}
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
