import { can } from "@/lib/auth/permissions";
import { requirePageContext } from "@/lib/auth/workspace";
import { NewWorkspaceForm } from "./_Form";

export default async function NewWorkspacePage() {
  const { role } = await requirePageContext();
  return (
    <>
      <div className="pagehead">
        <h1>New workspace</h1>
        <p>A separate space for another brand or client — its own accounts, posts, inbox, analytics and team.</p>
      </div>
      <div className="card" style={{ maxWidth: 480 }}>
        {can(role, "manage_users") ? (
          <NewWorkspaceForm />
        ) : (
          <div className="notice warn">Only admins can create workspaces.</div>
        )}
      </div>
    </>
  );
}
