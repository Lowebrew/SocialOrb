// Workspace scoping. Every server action and page resolves the caller's workspace
// through here and filters all reads/writes by it, so data never crosses workspaces.
// Roles are per-workspace (WorkspaceMember.role); User.role is only a fallback.

import "server-only";

import { redirect } from "next/navigation";
import { prisma } from "@/lib/db/client";
import { getSessionUser, type SessionUser } from "@/lib/auth/session";

export interface WorkspaceContext {
  user: SessionUser;
  workspaceId: string;
  role: string;
}

export const NO_WORKSPACE_MESSAGE =
  "Your account isn't a member of any workspace. Ask an admin to add you.";

export async function getWorkspaceContext(): Promise<WorkspaceContext | null> {
  const user = await getSessionUser();
  if (!user) return null;

  const membership = await prisma.workspaceMember.findFirst({
    where: { userId: user.id },
    orderBy: { workspace: { createdAt: "asc" } },
  });
  if (!membership) return null;

  return { user, workspaceId: membership.workspaceId, role: membership.role || user.role };
}

// For server actions: throws, so callers can turn it into an error result.
export async function requireWorkspaceContext(): Promise<WorkspaceContext> {
  const context = await getWorkspaceContext();
  if (!context) throw new Error("Not authenticated or no workspace membership.");
  return context;
}

// For server actions that return { error } results instead of throwing.
export async function actionContext(): Promise<
  { context: WorkspaceContext; error?: undefined } | { context?: undefined; error: string }
> {
  const context = await getWorkspaceContext();
  if (context?.user.mustChangePassword) return { error: "Change your temporary password first." };
  if (context) return { context };
  return { error: (await getSessionUser()) ? NO_WORKSPACE_MESSAGE : "Not authenticated." };
}

// For pages: redirects signed-out users to /login. A signed-in user with no
// membership is handled by the app layout (it renders a notice, not the page).
export async function requirePageContext(): Promise<WorkspaceContext> {
  const context = await getWorkspaceContext();
  if (context) return context;
  if (!(await getSessionUser())) redirect("/api/auth/signout");
  throw new Error(NO_WORKSPACE_MESSAGE);
}
