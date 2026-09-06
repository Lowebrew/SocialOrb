import { prisma } from "@/lib/db/client";
import { getAdapter } from "@/lib/adapters";
import type { Network } from "@/lib/shared/types";
import { Composer, type ComposerAccount } from "./_Composer";

export default async function ComposePage() {
  const rows = await prisma.socialAccount.findMany({
    where: { status: "connected" },
    orderBy: { createdAt: "asc" },
  });

  const accounts: ComposerAccount[] = rows.map((a) => ({
    id: a.id,
    network: a.network as Network,
    handle: a.handle,
    displayName: a.displayName,
    maxChars: getAdapter(a.network as Network).capabilities().limits.maxChars,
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
