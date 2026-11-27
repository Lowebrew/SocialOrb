import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth/session";
import { getWorkspaceContext, listUserWorkspaces, NO_WORKSPACE_MESSAGE } from "@/lib/auth/workspace";
import { getViewerTimeZone } from "@/lib/viewer-time-zone";
import { Sidebar } from "./_components/Sidebar";
import { TimeZoneSync } from "./_components/TimeZoneSync";

// AGPL-3.0 §13: a modified version run as a service must offer its source to users.
// Set SOURCE_CODE_URL to where your version's source lives; the sidebar links to it.
function sourceCodeUrl(): string | undefined {
  const url = process.env.SOURCE_CODE_URL?.trim();
  return url && /^https?:\/\//.test(url) ? url : undefined;
}

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const context = await getWorkspaceContext();
  if (!context) {
    const user = await getSessionUser();
    // No valid session (expired, revoked, or user removed): clear the cookie and sign in again.
    if (!user) redirect("/api/auth/signout");
    // Signed in but not a member of any workspace: show nothing workspace-scoped.
    return (
      <div className="app">
        <Sidebar user={{ name: user.name, email: user.email, role: "viewer" }} workspaces={[]} currentWorkspaceId="" sourceUrl={sourceCodeUrl()} />
        <main className="content">
          <div className="notice warn">{NO_WORKSPACE_MESSAGE}</div>
        </main>
      </div>
    );
  }

  const { user, role } = context;
  if (user.mustChangePassword) redirect("/change-password");
  const timeZone = await getViewerTimeZone();
  const workspaces = await listUserWorkspaces(user.id);
  return (
    <div className="app">
      <TimeZoneSync current={timeZone} />
      <Sidebar user={{ name: user.name, email: user.email, role }} workspaces={workspaces} currentWorkspaceId={context.workspaceId} sourceUrl={sourceCodeUrl()} />
      <main className="content">{children}</main>
    </div>
  );
}
