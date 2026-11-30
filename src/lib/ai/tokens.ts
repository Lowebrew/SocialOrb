// Personal access tokens for AI assistants (MCP).
//
// A token acts as the person who created it, in one workspace, with that
// person's CURRENT role there, and only through the AI actor (drafts only, see
// core/posts). Every request re-checks everything that could have changed since
// the token was made: revoked, expired, password changed, temporary password,
// removed from the workspace, or the workspace turned AI access off.
//
// Tokens are 256-bit random values, so a plain SHA-256 is a safe way to store
// them (no salt or slow hash needed); the plaintext is shown once and never kept.

import { createHash, randomBytes } from "node:crypto";
import { prisma } from "@/lib/db/client";
import type { Actor } from "@/lib/core/posts";
import { TOKEN_LIFETIMES_DAYS } from "./token-options";

export { TOKEN_LIFETIMES_DAYS };

export const TOKEN_PREFIX = "so_pat_";
export const MAX_TOKENS_PER_USER = 20;
const TOUCH_INTERVAL_MS = 60_000; // lastUsedAt is written at most once a minute

// AI access is off unless the server operator turns it on.
export function isAiAccessEnabled(): boolean {
  return ["1", "true", "yes"].includes((process.env.MCP_ENABLED ?? "").trim().toLowerCase());
}

export function hashToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export async function createApiToken(input: {
  userId: string;
  workspaceId: string;
  name: string;
  days: number;
}): Promise<{ token: string; id: string } | { error: string }> {
  const name = input.name.trim().slice(0, 60);
  if (!name) return { error: "Give the token a name, such as the assistant it's for." };
  if (!(TOKEN_LIFETIMES_DAYS as readonly number[]).includes(input.days)) return { error: "Pick how long the token lasts." };

  const [user, workspace, member, active] = await Promise.all([
    prisma.user.findUnique({ where: { id: input.userId }, select: { sessionVersion: true } }),
    prisma.workspace.findUnique({ where: { id: input.workspaceId }, select: { aiAccess: true } }),
    prisma.workspaceMember.findFirst({ where: { userId: input.userId, workspaceId: input.workspaceId }, select: { id: true } }),
    prisma.apiToken.count({ where: { userId: input.userId, revokedAt: null, expiresAt: { gt: new Date() } } }),
  ]);
  if (!user || !member) return { error: "You aren't a member of this workspace." };
  if (!workspace?.aiAccess) return { error: "AI assistants aren't allowed in this workspace. An admin can turn them on under Team." };
  if (active >= MAX_TOKENS_PER_USER) return { error: `You already have ${MAX_TOKENS_PER_USER} active tokens. Revoke one first.` };

  const token = TOKEN_PREFIX + randomBytes(32).toString("base64url");
  const row = await prisma.apiToken.create({
    data: {
      userId: input.userId,
      workspaceId: input.workspaceId,
      name,
      tokenHash: hashToken(token),
      hint: token.slice(-4),
      sessionVersion: user.sessionVersion,
      expiresAt: new Date(Date.now() + input.days * 24 * 60 * 60_000),
    },
  });
  await prisma.auditLog.create({
    data: { workspaceId: input.workspaceId, userId: input.userId, action: "ai.token.create", detail: `token=${row.id} name=${name} days=${input.days}` },
  });
  return { token, id: row.id };
}

// Revokes one of the person's own tokens.
export async function revokeApiToken(userId: string, tokenId: string): Promise<boolean> {
  const token = await prisma.apiToken.findFirst({ where: { id: tokenId, userId, revokedAt: null } });
  if (!token) return false;
  await prisma.apiToken.update({ where: { id: token.id }, data: { revokedAt: new Date() } });
  await prisma.auditLog.create({
    data: { workspaceId: token.workspaceId, userId, action: "ai.token.revoke", detail: `token=${token.id} name=${token.name}` },
  });
  return true;
}

export type TokenCheck =
  | { actor: Actor; tokenId: string; expiresAt: Date; error?: undefined }
  | { error: string; actor?: undefined };

// Resolves an `Authorization: Bearer` token to the AI actor it may act as.
export async function verifyApiToken(token: string): Promise<TokenCheck> {
  const denied = { error: "Invalid or expired token." };
  if (!isAiAccessEnabled()) return { error: "AI access is turned off on this server." };
  if (!token.startsWith(TOKEN_PREFIX) || token.length > 200) return denied;

  const row = await prisma.apiToken.findUnique({
    where: { tokenHash: hashToken(token) },
    include: { user: { select: { sessionVersion: true, mustChangePassword: true } }, workspace: { select: { aiAccess: true } } },
  });
  const now = new Date();
  if (!row || row.revokedAt || row.expiresAt <= now) return denied;
  if (row.user.sessionVersion !== row.sessionVersion) return denied; // password changed or reset since
  if (row.user.mustChangePassword) return { error: "Change your temporary password in SocialOrb first." };
  if (!row.workspace.aiAccess) return { error: "AI assistants aren't allowed in this workspace." };
  const member = await prisma.workspaceMember.findFirst({
    where: { userId: row.userId, workspaceId: row.workspaceId },
    select: { role: true },
  });
  if (!member) return denied;

  if (!row.lastUsedAt || now.getTime() - row.lastUsedAt.getTime() > TOUCH_INTERVAL_MS) {
    await prisma.apiToken.update({ where: { id: row.id }, data: { lastUsedAt: now } }).catch(() => {});
  }
  return {
    actor: { userId: row.userId, workspaceId: row.workspaceId, role: member.role, via: "ai" },
    tokenId: row.id,
    expiresAt: row.expiresAt,
  };
}

// A simple per-token request limit, per process. Enough to stop a runaway
// assistant loop; not a substitute for a reverse proxy's limits.
const WINDOW_MS = 60_000;
export const REQUESTS_PER_MINUTE = 120;
const recent = new Map<string, number[]>();

export function takeRequestSlot(tokenId: string, now = Date.now()): boolean {
  const kept = (recent.get(tokenId) ?? []).filter((t) => now - t < WINDOW_MS);
  if (kept.length >= REQUESTS_PER_MINUTE) {
    recent.set(tokenId, kept);
    return false;
  }
  kept.push(now);
  recent.set(tokenId, kept);
  if (recent.size > 10_000) for (const [k, v] of recent) if (!v.some((t) => now - t < WINDOW_MS)) recent.delete(k);
  return true;
}
