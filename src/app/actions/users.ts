"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/db/client";
import { getSessionUser } from "@/lib/auth/session";
import { hashPassword } from "@/lib/auth/password";
import { assertCan, ROLES, type Role } from "@/lib/auth/permissions";

async function requireAdmin() {
  const user = await getSessionUser();
  if (!user) throw new Error("Not authenticated.");
  assertCan(user.role, "manage_users");
  return user;
}

async function defaultWorkspaceId(): Promise<string> {
  const ws = await prisma.workspace.findFirst({ orderBy: { createdAt: "asc" } });
  if (ws) return ws.id;
  return (await prisma.workspace.create({ data: { name: "Default Workspace" } })).id;
}

export async function createUserAction(
  _prev: unknown,
  formData: FormData,
): Promise<{ error?: string; ok?: string }> {
  let admin;
  try {
    admin = await requireAdmin();
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Forbidden." };
  }

  const email = String(formData.get("email") ?? "").trim().toLowerCase();
  const name = String(formData.get("name") ?? "").trim();
  const role = String(formData.get("role") ?? "editor") as Role;
  const password = String(formData.get("password") ?? "");

  if (!email || !name || !password) return { error: "Name, email, and a temporary password are required." };
  if (password.length < 8) return { error: "Temporary password must be at least 8 characters." };
  if (!ROLES.includes(role)) return { error: "Invalid role." };
  if (await prisma.user.findUnique({ where: { email } })) return { error: "A user with that email already exists." };

  const user = await prisma.user.create({
    data: { email, name, role, passwordHash: await hashPassword(password) },
  });
  await prisma.workspaceMember.create({
    data: { workspaceId: await defaultWorkspaceId(), userId: user.id, role },
  });
  await prisma.auditLog.create({
    data: { userId: admin.id, action: "user.create", detail: `${email} (${role})` },
  });
  revalidatePath("/team");
  return { ok: `Invited ${name} as ${role}.` };
}

export async function updateRoleAction(formData: FormData): Promise<void> {
  const admin = await requireAdmin();
  const userId = String(formData.get("userId") ?? "");
  const role = String(formData.get("role") ?? "") as Role;
  if (!userId || !ROLES.includes(role)) return;
  if (userId === admin.id) return; // don't let an admin demote themselves by accident
  await prisma.user.update({ where: { id: userId }, data: { role } });
  await prisma.workspaceMember.updateMany({ where: { userId }, data: { role } });
  await prisma.auditLog.create({ data: { userId: admin.id, action: "user.role", detail: `${userId} -> ${role}` } });
  revalidatePath("/team");
}

export async function deleteUserAction(formData: FormData): Promise<void> {
  const admin = await requireAdmin();
  const userId = String(formData.get("userId") ?? "");
  if (!userId || userId === admin.id) return; // can't delete yourself
  try {
    await prisma.user.delete({ where: { id: userId } });
    await prisma.auditLog.create({ data: { userId: admin.id, action: "user.delete", detail: userId } });
  } catch {
    // A user who authored posts/approvals can't be hard-deleted (FK). Deactivate
    // instead by demoting to viewer; full deactivation is a follow-up.
    await prisma.user.update({ where: { id: userId }, data: { role: "viewer" } });
    await prisma.auditLog.create({ data: { userId: admin.id, action: "user.deactivate", detail: userId } });
  }
  revalidatePath("/team");
}
