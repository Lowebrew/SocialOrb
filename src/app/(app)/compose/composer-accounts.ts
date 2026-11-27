// Accounts offered in the composer: connected, in this workspace, and able to
// publish (streaming platforms like Twitch have no feed posts).

import { prisma } from "@/lib/db/client";
import { getAdapter } from "@/lib/adapters";
import type { Network } from "@/lib/shared/types";
import type { ComposerAccount } from "./_Composer";

export async function loadComposerAccounts(workspaceId: string): Promise<ComposerAccount[]> {
  const rows = await prisma.socialAccount.findMany({
    where: { workspaceId, status: "connected" },
    orderBy: { createdAt: "asc" },
  });
  return rows.flatMap((a) => {
    const cap = getAdapter(a.network as Network).capabilities();
    if (!cap.publish) return [];
    return [{
      id: a.id,
      network: a.network as Network,
      handle: a.handle,
      displayName: a.displayName,
      maxChars: cap.limits.maxChars,
      maxMedia: cap.limits.maxMedia,
    }];
  });
}
