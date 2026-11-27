"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/db/client";
import { hashPassword } from "@/lib/auth/password";
import { can, ROLES, type Role } from "@/lib/auth/permissions";
import { actionContext, type WorkspaceContext } from "@/lib/auth/workspace";
import type { ActionResult } from "@/lib/shared/types";

async function adminContext(): Promise<{ context: WorkspaceContext; error?: undefined } | { context?: undefined; error: string }> {
  const res = await actionContext();
  if (!res.context) return res;
  if (!can(res.context.role, "manage_users")) return { error: "Only admins can manage team members." };
  return res;
}

export async function createUserAction(_prev: unknown, formData: FormData): Promise<ActionResult> {
  const { context, error } = await adminContext();
  if (!context) return { error };

  const email = String(formData.get("email") ?? "").trim().toLowerCase();
  const name = String(formData.get("name") ?? "").trim();
  const role = String(formData.get("role") ?? "editor") as Role;
  const password = String(formData.get("password") ?? "");

  if (!email) return { error: "Email is required." };
  if (!ROLES.includes(role)) return { error: "Invalid role." };

  // Someone who already has an account (e.g. in another workspace) is just added
  // here — their password and name stay as they are.
  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) {
    const already = await prisma.workspaceMember.findFirst({ where: { workspaceId: context.workspaceId, userId: existing.id } });
    if (already) return { error: `${existing.name} is already a member of this workspace.` };
    await prisma.workspaceMember.create({ data: { workspaceId: context.workspaceId, userId: existing.id, role } });
    await prisma.auditLog.create({
      data: { workspaceId: context.workspaceId, userId: context.user.id, action: "user.add", detail: `${email} (${role})` },
    });
    revalidatePath("/team");
    return { ok: `Added ${existing.name} (existing account) as ${role}.` };
  }

  if (!name || !password) return { error: "Name and a temporary password are required for a new account." };
  if (password.length < 8) return { error: "Temporary password must be at least 8 characters." };

  const user = await prisma.user.create({
    data: { email, name, role, passwordHash: await hashPassword(password), mustChangePassword: true },
  });
  await prisma.workspaceMember.create({
    data: { workspaceId: context.workspaceId, userId: user.id, role },
  });
  await prisma.auditLog.create({
    data: { workspaceId: context.workspaceId, userId: context.user.id, action: "user.create", detail: `${email} (${role})` },
  });
  revalidatePath("/team");
  return { ok: `Invited ${name} as ${role}.` };
}

export async function updateRoleAction(_prev: ActionResult, formData: FormData): Promise<ActionResult> {
  const { context, error } = await adminContext();
  if (!context) return { error };
  const userId = String(formData.get("userId") ?? "");
  const role = String(formData.get("role") ?? "") as Role;
  if (!userId || !ROLES.includes(role)) return { error: "Invalid role." };
  if (userId === context.user.id) return { error: "You can't change your own role." };

  const membership = await prisma.workspaceMember.findFirst({
    where: { userId, workspaceId: context.workspaceId },
  });
  if (!membership) return { error: "User is not a member of this workspace." };

  await prisma.workspaceMember.update({ where: { id: membership.id }, data: { role } });
  // Keep the legacy global role in step (it's the fallback when a membership has none).
  await prisma.user.update({ where: { id: userId }, data: { role } });
  await prisma.auditLog.create({ data: { workspaceId: context.workspaceId, userId: context.user.id, action: "user.role", detail: `${userId} -> ${role}` } });
  revalidatePath("/team");
  return {};
}

// Give a member a new temporary password. Signs them out everywhere; they must
// choose their own password at next sign-in.
export async function resetPasswordAction(_prev: ActionResult, formData: FormData): Promise<ActionResult> {
  const { context, error } = await adminContext();
  if (!context) return { error };
  const userId = String(formData.get("userId") ?? "");
  const password = String(formData.get("password") ?? "");
  if (userId === context.user.id) return { error: "Use Change password for your own account." };
  if (password.length < 8) return { error: "Temporary password must be at least 8 characters." };
  const membership = await prisma.workspaceMember.findFirst({ where: { userId, workspaceId: context.workspaceId } });
  if (!membership) return { error: "User is not a member of this workspace." };

  await prisma.user.update({
    where: { id: userId },
    data: { passwordHash: await hashPassword(password), mustChangePassword: true, sessionVersion: { increment: 1 } },
  });
  await prisma.auditLog.create({ data: { workspaceId: context.workspaceId, userId: context.user.id, action: "user.password_reset", detail: userId } });
  revalidatePath("/team");
  return { ok: "Temporary password set — they'll choose a new one at next sign-in." };
}

export async function deleteUserAction(_prev: ActionResult, formData: FormData): Promise<ActionResult> {
  const { context, error } = await adminContext();
  if (!context) return { error };
  const userId = String(formData.get("userId") ?? "");
  if (!userId) return { error: "Missing user." };
  if (userId === context.user.id) return { error: "You can't remove yourself." };

  const membership = await prisma.workspaceMember.findFirst({
    where: { userId, workspaceId: context.workspaceId },
  });
  if (!membership) return { error: "User is not a member of this workspace." };

  // A user who also belongs to other workspaces only loses access to this one.
  const otherMemberships = await prisma.workspaceMember.count({
    where: { userId, workspaceId: { not: context.workspaceId } },
  });
  if (otherMemberships > 0) {
    await prisma.workspaceMember.delete({ where: { id: membership.id } });
    await prisma.auditLog.create({ data: { workspaceId: context.workspaceId, userId: context.user.id, action: "user.remove", detail: userId } });
    revalidatePath("/team");
    return {};
  }

  try {
    await prisma.user.delete({ where: { id: userId } });
    await prisma.auditLog.create({ data: { workspaceId: context.workspaceId, userId: context.user.id, action: "user.delete", detail: userId } });
  } catch {
    // A user who authored posts/approvals can't be hard-deleted (FK). Deactivate
    // instead by demoting to viewer; full deactivation is a follow-up.
    await prisma.workspaceMember.update({ where: { id: membership.id }, data: { role: "viewer" } });
    await prisma.user.update({ where: { id: userId }, data: { role: "viewer" } });
    await prisma.auditLog.create({ data: { workspaceId: context.workspaceId, userId: context.user.id, action: "user.deactivate", detail: userId } });
  }
  revalidatePath("/team");
  return {};
}
