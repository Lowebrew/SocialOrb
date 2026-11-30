"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/db/client";
import { can } from "@/lib/auth/permissions";
import { actionContext } from "@/lib/auth/workspace";
import { createApiToken, isAiAccessEnabled, revokeApiToken } from "@/lib/ai/tokens";
import { clearSuggestion } from "@/lib/core/inbox-suggestions";
import type { ActionResult } from "@/lib/shared/types";

// The new token is returned once, to be shown once. It is never stored in plaintext.
export async function createTokenAction(_prev: ActionResult & { token?: string }, formData: FormData): Promise<ActionResult & { token?: string }> {
  const { context, error } = await actionContext();
  if (!context) return { error };
  if (!isAiAccessEnabled()) return { error: "AI access is turned off on this server." };
  const res = await createApiToken({
    userId: context.user.id,
    workspaceId: context.workspaceId,
    name: String(formData.get("name") ?? ""),
    days: Number(formData.get("days") ?? 0),
  });
  if ("error" in res) return { error: res.error };
  revalidatePath("/settings");
  return { ok: "Token created. Copy it now: it won't be shown again.", token: res.token };
}

export async function revokeTokenAction(_prev: ActionResult, formData: FormData): Promise<ActionResult> {
  const { context, error } = await actionContext();
  if (!context) return { error };
  const revoked = await revokeApiToken(context.user.id, String(formData.get("tokenId") ?? ""));
  if (!revoked) return { error: "Token not found or already revoked." };
  revalidatePath("/settings");
  return {};
}

// Workspace admins decide whether AI assistants may work in their workspace.
// Turning it off stops every token for the workspace at once (they're re-checked
// on each request) without revoking them.
export async function setWorkspaceAiAccessAction(_prev: ActionResult, formData: FormData): Promise<ActionResult> {
  const { context, error } = await actionContext();
  if (!context) return { error };
  if (!can(context.role, "manage_users")) return { error: "Only admins can change this." };
  const enabled = String(formData.get("enabled") ?? "") === "1";
  await prisma.workspace.update({ where: { id: context.workspaceId }, data: { aiAccess: enabled } });
  await prisma.auditLog.create({
    data: { workspaceId: context.workspaceId, userId: context.user.id, action: "ai.access", detail: enabled ? "allowed" : "blocked" },
  });
  revalidatePath("/team");
  revalidatePath("/settings");
  return { ok: enabled ? "AI assistants are allowed in this workspace." : "AI assistants are blocked in this workspace." };
}

export async function dismissSuggestionAction(_prev: ActionResult, formData: FormData): Promise<ActionResult> {
  const { context, error } = await actionContext();
  if (!context) return { error };
  const res = await clearSuggestion(
    { userId: context.user.id, workspaceId: context.workspaceId, role: context.role },
    String(formData.get("id") ?? ""),
  );
  if ("error" in res) return { error: res.error };
  revalidatePath("/inbox");
  return {};
}
