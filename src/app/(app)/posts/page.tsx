import Link from "next/link";
import { prisma } from "@/lib/db/client";
import type { Network } from "@/lib/shared/types";
import { can } from "@/lib/auth/permissions";
import { requirePageContext } from "@/lib/auth/workspace";
import { getViewerTimeZone } from "@/lib/viewer-time-zone";
import { formatDateTime, formatTime } from "@/lib/time";
import { isEditable, isPublishable, postStatusLabel, postStatusTone } from "@/lib/core/post-status";
import { NetChip } from "../_components/NetChip";
import { ActionForm, SubmitButton } from "../_components/ActionForm";
import {
  approvePostAction,
  deletePostAction,
  publishNowAction,
  rejectPostAction,
  unschedulePostAction,
} from "@/app/actions/posts";
import { truncate } from "@/lib/shared/text";

export default async function PostsPage() {
  const { workspaceId, role } = await requirePageContext();
  const tz = await getViewerTimeZone();
  const canApprove = can(role, "approve");
  const canPublish = can(role, "compose");
  const posts = await prisma.post.findMany({
    where: { workspaceId },
    orderBy: { createdAt: "desc" },
    include: {
      targets: { include: { account: true } },
      author: true,
      approvals: { where: { status: { in: ["approved", "rejected"] } }, orderBy: { createdAt: "desc" }, take: 1, include: { decidedBy: true } },
    },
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
                    <div>{truncate(p.body, 90)}</div>
                    {(() => {
                      const media = JSON.parse(p.mediaJson || "[]") as { assetId: string }[];
                      return media.length > 0 ? (
                        <div className="row" style={{ gap: 4, marginTop: 4 }}>
                          {media.slice(0, 4).map((m) => (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img key={m.assetId} src={`/api/media/${m.assetId}`} alt="" style={{ width: 32, height: 32, objectFit: "cover", borderRadius: 4 }} />
                          ))}
                          {media.length > 4 && <span className="muted" style={{ fontSize: 11 }}>+{media.length - 4}</span>}
                        </div>
                      ) : null;
                    })()}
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
                  <td>
                    <span className={`pill ${postStatusTone(p.status)}`}>{postStatusLabel(p.status)}</span>
                    {p.source === "ai" && <span className="pill muted" style={{ marginLeft: 4 }} title="Written or edited through an AI assistant">AI draft</span>}
                  </td>
                  <td className="muted" style={{ fontSize: 12 }}>
                    {p.scheduledAt ? `⏰ ${formatDateTime(p.scheduledAt, tz)}` : formatDateTime(p.createdAt, tz)}
                  </td>
                  <td>
                    <div className="row" style={{ flexWrap: "wrap", gap: 6 }}>
                      {p.status === "pending_approval" && canApprove && (
                        <>
                          <ActionForm action={approvePostAction}>
                            <input type="hidden" name="postId" value={p.id} />
                            <SubmitButton className="btn small" pendingText="Approving…">Approve</SubmitButton>
                          </ActionForm>
                          <ActionForm action={rejectPostAction} className="row" style={{ gap: 4, flexWrap: "wrap" }}>
                            <input type="hidden" name="postId" value={p.id} />
                            <input name="note" placeholder="Reason (optional)" maxLength={1000} style={{ width: 150, padding: "4px 8px", fontSize: 12 }} />
                            <SubmitButton className="btn secondary small">Reject</SubmitButton>
                          </ActionForm>
                        </>
                      )}
                      {p.status === "pending_approval" && !canApprove && (
                        <span className="muted" style={{ fontSize: 12 }}>awaiting approver</span>
                      )}
                      {isPublishable(p.status) && canPublish && (
                        <ActionForm action={publishNowAction}>
                          <input type="hidden" name="postId" value={p.id} />
                          <SubmitButton className="btn small" pendingText="Publishing…">
                            {p.status === "partial" ? "Retry failed" : p.status === "failed" ? "Retry" : "Publish now"}
                          </SubmitButton>
                        </ActionForm>
                      )}
                      {isEditable(p.status) && canPublish && (
                        <Link className="btn secondary small" href={`/posts/${p.id}/edit`}>Edit</Link>
                      )}
                      {p.status === "scheduled" && canPublish && (
                        <ActionForm action={unschedulePostAction}>
                          <input type="hidden" name="postId" value={p.id} />
                          <SubmitButton className="btn secondary small">Unschedule</SubmitButton>
                        </ActionForm>
                      )}
                      {p.status !== "publishing" &&
                        canPublish &&
                        (canApprove || (p.status !== "published" && p.status !== "partial")) && (
                          <ActionForm
                            action={deletePostAction}
                            showOk
                            confirm={
                              p.status === "published" || p.status === "partial"
                                ? "Remove this post from SocialOrb? It stays live on the networks."
                                : "Delete this post? This can't be undone."
                            }
                          >
                            <input type="hidden" name="postId" value={p.id} />
                            <SubmitButton className="btn danger small">Delete</SubmitButton>
                          </ActionForm>
                        )}
                    </div>
                    {p.approvals[0] && (
                      <div className="muted" style={{ fontSize: 11, marginTop: 4 }}>
                        {p.approvals[0].status === "approved" ? "Approved" : "Rejected"}
                        {p.approvals[0].decidedBy ? ` by ${p.approvals[0].decidedBy.name}` : ""}
                        {p.approvals[0].note ? `: “${p.approvals[0].note}”` : ""}
                      </div>
                    )}
                    {p.targets.some((t) => t.error) && (
                      <div className="muted" style={{ fontSize: 11, marginTop: 4, color: "var(--danger)" }}>
                        {p.targets
                          .filter((t) => t.error)
                          .map((t) => `${t.account.network}: ${t.error}${t.nextAttemptAt ? ` (auto-retry ${formatTime(t.nextAttemptAt, tz)})` : ""}`)
                          .join("; ")}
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
