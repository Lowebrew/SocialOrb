// Workspace scoping. Every server action and page resolves the caller's workspace
// through here and filters all reads/writes by it, so data never crosses workspaces.
// Roles are per-workspace (WorkspaceMember.role); User.role is only a fallback.

import "server-only";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/db/client";
import { getSessionUser, type SessionUser } from "@/lib/auth/session";

export interface WorkspaceContext {
  user: SessionUser;
  workspaceId: string;
  workspaceName: string;
  role: string;
}

// The workspace a user is working in. Only ever honoured if they're a member, so a
// tampered cookie can at most pick among their own workspaces.
export const WORKSPACE_COOKIE = "st_ws";

export const NO_WORKSPACE_MESSAGE =
  "Your account isn't a member of any workspace. Ask an admin to add you.";

export async function getWorkspaceContext(): Promise<WorkspaceContext | null> {
  const user = await getSessionUser();
  if (!user) return null;

  const memberships = await prisma.workspaceMember.findMany({
    where: { userId: user.id },
    orderBy: { workspace: { createdAt: "asc" } },
    include: { workspace: { select: { name: true } } },
  });
  if (memberships.length === 0) return null;
  const wanted = (await cookies()).get(WORKSPACE_COOKIE)?.value;
  const membership = memberships.find((m) => m.workspaceId === wanted) ?? memberships[0];

  return {
    user,
    workspaceId: membership.workspaceId,
    workspaceName: membership.workspace.name,
    role: membership.role || user.role,
  };
}

// Workspaces the user belongs to (for the switcher).
export async function listUserWorkspaces(userId: string): Promise<{ id: string; name: string; role: string }[]> {
  const memberships = await prisma.workspaceMember.findMany({
    where: { userId },
    orderBy: { workspace: { createdAt: "asc" } },
    include: { workspace: { select: { name: true } } },
  });
  return memberships.map((m) => ({ id: m.workspaceId, name: m.workspace.name, role: m.role }));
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
