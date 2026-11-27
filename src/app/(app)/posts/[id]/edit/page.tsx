import Link from "next/link";
import { notFound } from "next/navigation";
import { prisma } from "@/lib/db/client";
import { can } from "@/lib/auth/permissions";
import { requirePageContext } from "@/lib/auth/workspace";
import { isEditable, postStatusLabel } from "@/lib/core/post-status";
import type { MediaDescriptor } from "@/lib/shared/types";
import { Composer, type ComposerInitial } from "../../../compose/_Composer";
import { loadComposerAccounts } from "../../../compose/composer-accounts";

export default async function EditPostPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { workspaceId, role } = await requirePageContext();
  const post = await prisma.post.findFirst({
    where: { id, workspaceId },
    include: { targets: true, approvals: { orderBy: { createdAt: "desc" }, take: 1 } },
  });
  if (!post) notFound();

  const head = (
    <div className="pagehead">
      <h1>Edit post</h1>
      <p><Link href="/posts">← Back to posts</Link></p>
    </div>
  );
  if (!can(role, "compose")) {
    return <>{head}<div className="notice warn">Your role ({role}) is read-only.</div></>;
  }
  if (!isEditable(post.status)) {
    return (
      <>
        {head}
        <div className="notice warn">
          This post is {postStatusLabel(post.status)} and can&apos;t be edited — it has already gone out
          (or is going out now). Create a new post instead.
        </div>
      </>
    );
  }

  const accounts = await loadComposerAccounts(workspaceId);
  const mode: ComposerInitial["mode"] =
    post.status === "scheduled" ? "schedule" : post.status === "pending_approval" ? "approval" : "draft";
  const initial: ComposerInitial = {
    postId: post.id,
    body: post.body,
    accountIds: post.targets.map((t) => t.socialAccountId).filter((id) => accounts.some((a) => a.id === id)),
    mode,
    scheduledAt: post.scheduledAt?.toISOString() ?? null,
    config: JSON.parse(post.configJson || "{}"),
    media: JSON.parse(post.mediaJson || "[]") as MediaDescriptor[],
  };
  const lastApproval = post.approvals[0];

  return (
    <>
      {head}
      {lastApproval?.status === "approved" && !can(role, "approve") && (
        <div className="notice warn" style={{ maxWidth: 640, marginBottom: 12 }}>
          This post was approved. Saving changes requires approval again (or save it as a draft).
        </div>
      )}
      {lastApproval?.status === "rejected" && lastApproval.note && (
        <div className="notice" style={{ maxWidth: 640, marginBottom: 12 }}>
          <strong>Rejection note:</strong> {lastApproval.note}
        </div>
      )}
      <div className="card" style={{ maxWidth: 640 }}>
        <Composer accounts={accounts} initial={initial} />
      </div>
    </>
  );
}
