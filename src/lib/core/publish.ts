// Publish orchestration. A Post fans out to many PostTargets; each is published
// through its network adapter and succeeds/fails INDEPENDENTLY.

import { notifyPublishFailed } from "@/lib/notify/events";
import { prisma } from "@/lib/db/client";
import { getAdapter } from "@/lib/adapters";
import { isPermanentPublishError, PermanentPublishError, type AdapterAccount } from "@/lib/adapters/types";
import { decryptCreds } from "@/lib/crypto/tokens";
import type { Draft, Network } from "@/lib/shared/types";
import { nextRetryAt, rollupPostStatus } from "./post-status";

function toAdapterAccount(account: {
  id: string;
  network: string;
  handle: string;
  displayName: string;
  externalId: string | null;
  encryptedCreds: string | null;
}): AdapterAccount {
  return {
    id: account.id,
    network: account.network as Network,
    handle: account.handle,
    displayName: account.displayName,
    externalId: account.externalId,
    creds: decryptCreds(account.encryptedCreds),
  };
}

// Publish a post's not-yet-published targets. Returns a summary.
//   mode "all" (default): attempt every unpublished target — publish now / manual retry.
//   mode "due": only targets whose automatic retry is due — used by the scheduler.
// Callers that can race (scheduler, publish-now, approve) must first claim the
// post with a conditional status update so only one process publishes it.
export async function publishPost(
  postId: string,
  { mode = "all", now = new Date(), actorId }: { mode?: "all" | "due"; now?: Date; actorId?: string } = {},
): Promise<{ published: number; failed: number }> {
  const post = await prisma.post.findUnique({
    where: { id: postId },
    include: { targets: { include: { account: true } } },
  });
  if (!post) throw new Error(`Post ${postId} not found.`);

  await prisma.post.update({ where: { id: postId }, data: { status: "publishing" } });

  const draft: Draft = {
    body: post.body,
    media: JSON.parse(post.mediaJson || "[]"),
    extra: JSON.parse(post.configJson || "{}"),
  };
  let published = 0;
  let failed = 0;
  const finalFailures: { network: string; handle: string; error: string }[] = [];

  for (const target of post.targets) {
    if (target.status === "published") {
      published++;
      continue;
    }
    const due = target.status === "pending" || (target.nextAttemptAt !== null && target.nextAttemptAt <= now);
    if (mode === "due" && !due) {
      failed++; // still failed; not retrying this one yet (or ever)
      continue;
    }
    const attempts = target.attempts + 1;
    try {
      if (target.account.status !== "connected") {
        throw new PermanentPublishError(`@${target.account.handle} is disconnected — reconnect it on the Accounts page.`);
      }
      const adapter = getAdapter(target.account.network as Network);
      if (!adapter.capabilities().publish) {
        throw new PermanentPublishError(`${target.account.network} cannot publish under the current plan.`);
      }
      const result = await adapter.publish(toAdapterAccount(target.account), draft);
      await prisma.postTarget.update({
        where: { id: target.id },
        data: {
          status: "published",
          externalPostId: result.externalPostId,
          permalink: result.permalink,
          publishedAt: new Date(),
          error: null,
          attempts,
          nextAttemptAt: null,
        },
      });
      published++;
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      const nextAttemptAt = nextRetryAt(attempts, isPermanentPublishError(err));
      await prisma.postTarget.update({
        where: { id: target.id },
        data: { status: "failed", error, attempts, nextAttemptAt },
      });
      if (!nextAttemptAt) finalFailures.push({ network: target.account.network, handle: target.account.handle, error });
      failed++;
    }
  }

  const status = rollupPostStatus(published, failed);
  await prisma.post.update({ where: { id: postId }, data: { status } });
  await prisma.auditLog.create({
    data: {
      workspaceId: post.workspaceId,
      action: "post.publish",
      detail: `post=${postId} published=${published} failed=${failed}`,
    },
  });

  await notifyPublishFailed({ postId, actorId, failures: finalFailures, published });

  return { published, failed };
}
