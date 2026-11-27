import { can } from "@/lib/auth/permissions";
import { requirePageContext } from "@/lib/auth/workspace";
import { Composer } from "./_Composer";
import { loadComposerAccounts } from "./composer-accounts";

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

  const accounts = await loadComposerAccounts(workspaceId);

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
