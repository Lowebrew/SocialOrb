import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth/session";
import { getWorkspaceContext, NO_WORKSPACE_MESSAGE } from "@/lib/auth/workspace";
import { getViewerTimeZone } from "@/lib/viewer-time-zone";
import { Sidebar } from "./_components/Sidebar";
import { TimeZoneSync } from "./_components/TimeZoneSync";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const context = await getWorkspaceContext();
  if (!context) {
    const user = await getSessionUser();
    if (!user) redirect("/login");
    // Signed in but not a member of any workspace: show nothing workspace-scoped.
    return (
      <div className="app">
        <Sidebar user={{ name: user.name, email: user.email, role: "viewer" }} />
        <main className="content">
          <div className="notice warn">{NO_WORKSPACE_MESSAGE}</div>
        </main>
      </div>
    );
  }

  const { user, role } = context;
  const timeZone = await getViewerTimeZone();
  return (
    <div className="app">
      <TimeZoneSync current={timeZone} />
      <Sidebar user={{ name: user.name, email: user.email, role }} />
      <main className="content">{children}</main>
    </div>
  );
}
