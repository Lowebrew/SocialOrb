"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/db/client";
import { can } from "@/lib/auth/permissions";
import { actionContext, WORKSPACE_COOKIE } from "@/lib/auth/workspace";
import type { ActionResult } from "@/lib/shared/types";

const COOKIE_OPTS = {
  httpOnly: true,
  sameSite: "lax" as const,
  secure: process.env.NODE_ENV === "production",
  path: "/",
  maxAge: 60 * 60 * 24 * 365,
};

function cleanName(raw: FormDataEntryValue | null): string {
  return String(raw ?? "").replace(/\s+/g, " ").trim().slice(0, 80);
}

// Switch the active workspace (must be a member).
export async function switchWorkspaceAction(formData: FormData): Promise<void> {
  const { context } = await actionContext();
  if (!context) redirect("/api/auth/signout");
  const workspaceId = String(formData.get("workspaceId") ?? "");
  const member = await prisma.workspaceMember.findFirst({ where: { userId: context.user.id, workspaceId } });
  if (member) (await cookies()).set(WORKSPACE_COOKIE, workspaceId, COOKIE_OPTS);
  redirect("/dashboard");
}

// Create a workspace (e.g. a new brand/client). Admins only; the creator becomes
// its admin and it becomes the active workspace.
export async function createWorkspaceAction(_prev: ActionResult, formData: FormData): Promise<ActionResult> {
  const { context, error } = await actionContext();
  if (!context) return { error };
  if (!can(context.role, "manage_users")) return { error: "Only admins can create workspaces." };
  const name = cleanName(formData.get("name"));
  if (!name) return { error: "Give the workspace a name." };

  const ws = await prisma.workspace.create({
    data: { name, members: { create: { userId: context.user.id, role: "admin" } } },
  });
  await prisma.auditLog.create({
    data: { workspaceId: ws.id, userId: context.user.id, action: "workspace.create", detail: name },
  });
  (await cookies()).set(WORKSPACE_COOKIE, ws.id, COOKIE_OPTS);
  redirect("/accounts");
}

export async function renameWorkspaceAction(_prev: ActionResult, formData: FormData): Promise<ActionResult> {
  const { context, error } = await actionContext();
  if (!context) return { error };
  if (!can(context.role, "manage_users")) return { error: "Only admins can rename the workspace." };
  const name = cleanName(formData.get("name"));
  if (!name) return { error: "Give the workspace a name." };
  await prisma.workspace.update({ where: { id: context.workspaceId }, data: { name } });
  await prisma.auditLog.create({
    data: { workspaceId: context.workspaceId, userId: context.user.id, action: "workspace.rename", detail: `${context.workspaceName} -> ${name}` },
  });
  revalidatePath("/", "layout");
  return { ok: "Workspace renamed." };
}
