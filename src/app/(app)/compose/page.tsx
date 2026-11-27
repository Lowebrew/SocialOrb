import { prisma } from "@/lib/db/client";
import { getAdapter } from "@/lib/adapters";
import { can } from "@/lib/auth/permissions";
import { requirePageContext } from "@/lib/auth/workspace";
import type { Network } from "@/lib/shared/types";
import { Composer, type ComposerAccount } from "./_Composer";

export default async function ComposePage() {
  const { workspaceId, role } = await requirePageContext();
  if (!can(role, "compose")) {
    return (
      <>
        <div className="pagehead"><h1>Compose</h1></div>
        <div className="notice warn">
          Your role ({role}) is read-only. Composing requires an editor role or higher — ask an
          admin on the Team page.
        </div>
      </>
    );
  }

  const rows = await prisma.socialAccount.findMany({
    where: { workspaceId, status: "connected" },
    orderBy: { createdAt: "asc" },
  });

  // Only networks that can publish a post appear in the composer. Streaming
  // platforms (e.g. Twitch) have no feed posting and are managed elsewhere.
  const accounts: ComposerAccount[] = rows
    .filter((a) => getAdapter(a.network as Network).capabilities().publish)
    .map((a) => ({
      id: a.id,
      network: a.network as Network,
      handle: a.handle,
      displayName: a.displayName,
      maxChars: getAdapter(a.network as Network).capabilities().limits.maxChars,
      maxMedia: getAdapter(a.network as Network).capabilities().limits.maxMedia,
    }));

  return (
    <>
      <div className="pagehead">
        <h1>Compose</h1>
        <p>Write once, publish or schedule across your networks.</p>
      </div>
      <div className="card" style={{ maxWidth: 640 }}>
        <Composer accounts={accounts} />
      </div>
    </>
  );
}
