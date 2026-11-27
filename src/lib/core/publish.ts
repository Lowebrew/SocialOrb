// Publish orchestration. A Post fans out to many PostTargets; each is published
// through its network adapter and succeeds/fails INDEPENDENTLY.

import { prisma } from "@/lib/db/client";
import { getAdapter } from "@/lib/adapters";
import type { AdapterAccount } from "@/lib/adapters/types";
import { decryptCreds } from "@/lib/crypto/tokens";
import type { Draft, Network } from "@/lib/shared/types";
import { rollupPostStatus } from "./post-status";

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

// Publish every not-yet-published target of a post. Returns a summary.
// Callers that can race (scheduler, publish-now, approve) must first claim the
// post with a conditional status update so only one process publishes it.
export async function publishPost(postId: string): Promise<{ published: number; failed: number }> {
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

  for (const target of post.targets) {
    if (target.status === "published") {
      published++;
      continue;
    }
    try {
      const adapter = getAdapter(target.account.network as Network);
      if (!adapter.capabilities().publish) {
        throw new Error(`${target.account.network} cannot publish under the current plan.`);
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
        },
      });
      published++;
    } catch (err) {
      await prisma.postTarget.update({
        where: { id: target.id },
        data: { status: "failed", error: err instanceof Error ? err.message : String(err) },
      });
      failed++;
    }
  }

  const status = rollupPostStatus(published, failed);
  await prisma.post.update({ where: { id: postId }, data: { status } });
  await prisma.auditLog.create({
    data: {
      action: "post.publish",
      detail: `post=${postId} published=${published} failed=${failed}`,
    },
  });

  return { published, failed };
}
