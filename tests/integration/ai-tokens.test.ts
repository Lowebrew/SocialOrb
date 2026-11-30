// AI access tokens: who can create them, and every way one stops working.

import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { form, loginAs, seedWorkspace, setup } from "./helpers";

const env = setup();

let prisma: typeof import("@/lib/db/client").prisma;
let tokens: typeof import("@/lib/ai/tokens");
before(async () => {
  ({ prisma } = await import("@/lib/db/client"));
  tokens = await import("@/lib/ai/tokens");
});
beforeEach(() => {
  process.env.MCP_ENABLED = "1";
});
after(async () => {
  delete process.env.MCP_ENABLED;
  await prisma.$disconnect();
  env.cleanup();
});

async function newToken(userId: string, workspaceId: string) {
  const res = await tokens.createApiToken({ userId, workspaceId, name: "test", days: 30 });
  assert.ok("token" in res, JSON.stringify(res));
  return res.token;
}

test("tokens need the workspace to allow AI, and are stored only as a hash", async () => {
  const { ws, users } = await seedWorkspace(["editor"]);
  const refused = await tokens.createApiToken({ userId: users.editor.id, workspaceId: ws.id, name: "x", days: 30 });
  assert.match("error" in refused ? refused.error : "", /aren't allowed in this workspace/);

  await prisma.workspace.update({ where: { id: ws.id }, data: { aiAccess: true } });
  assert.match(JSON.stringify(await tokens.createApiToken({ userId: users.editor.id, workspaceId: ws.id, name: " ", days: 30 })), /Give the token a name/);
  assert.match(JSON.stringify(await tokens.createApiToken({ userId: users.editor.id, workspaceId: ws.id, name: "x", days: 2 })), /how long/);
  const outsider = (await seedWorkspace(["admin"])).users.admin;
  assert.match(JSON.stringify(await tokens.createApiToken({ userId: outsider.id, workspaceId: ws.id, name: "x", days: 30 })), /aren't a member/);

  const token = await newToken(users.editor.id, ws.id);
  assert.match(token, /^so_pat_[A-Za-z0-9_-]{43}$/);
  const row = await prisma.apiToken.findFirstOrThrow({ where: { userId: users.editor.id } });
  assert.notEqual(row.tokenHash, token);
  assert.equal(row.tokenHash, tokens.hashToken(token));
  assert.equal(JSON.stringify(row).includes(token), false, "the plaintext token is never stored");
  assert.equal(row.hint, token.slice(-4));

  const ok = await tokens.verifyApiToken(token);
  assert.deepEqual(ok.actor, { userId: users.editor.id, workspaceId: ws.id, role: "editor", via: "ai" });
  assert.ok((await prisma.apiToken.findUniqueOrThrow({ where: { id: row.id } })).lastUsedAt);
});

test("a token stops working when anything it depends on changes", async () => {
  const { ws, users } = await seedWorkspace(["editor", "admin"]);
  await prisma.workspace.update({ where: { id: ws.id }, data: { aiAccess: true } });
  const fresh = () => newToken(users.editor.id, ws.id);
  const denied = async (token: string, pattern: RegExp) => {
    const res = await tokens.verifyApiToken(token);
    assert.equal(res.actor, undefined);
    assert.match(res.error ?? "", pattern);
  };

  await denied("so_pat_not-a-real-token", /Invalid or expired/);
  await denied("Bearer nonsense", /Invalid or expired/);

  // The server operator turns AI off
  const t1 = await fresh();
  delete process.env.MCP_ENABLED;
  await denied(t1, /turned off on this server/);
  process.env.MCP_ENABLED = "1";

  // Revoked by its owner, and only by its owner
  const id1 = (await prisma.apiToken.findFirstOrThrow({ where: { tokenHash: tokens.hashToken(t1) } })).id;
  assert.equal(await tokens.revokeApiToken(users.admin.id, id1), false, "someone else's token");
  assert.equal(await tokens.revokeApiToken(users.editor.id, id1), true);
  await denied(t1, /Invalid or expired/);

  // Expired
  const t2 = await fresh();
  await prisma.apiToken.update({ where: { tokenHash: tokens.hashToken(t2) }, data: { expiresAt: new Date(Date.now() - 1000) } });
  await denied(t2, /Invalid or expired/);

  // Role changes apply at once
  const t3 = await fresh();
  await prisma.workspaceMember.updateMany({ where: { userId: users.editor.id, workspaceId: ws.id }, data: { role: "viewer" } });
  assert.equal((await tokens.verifyApiToken(t3)).actor?.role, "viewer");
  await prisma.workspaceMember.updateMany({ where: { userId: users.editor.id, workspaceId: ws.id }, data: { role: "editor" } });

  // The workspace blocks AI assistants
  await prisma.workspace.update({ where: { id: ws.id }, data: { aiAccess: false } });
  await denied(t3, /aren't allowed in this workspace/);
  await prisma.workspace.update({ where: { id: ws.id }, data: { aiAccess: true } });

  // A temporary password must be changed first
  await prisma.user.update({ where: { id: users.editor.id }, data: { mustChangePassword: true } });
  await denied(t3, /temporary password/);
  await prisma.user.update({ where: { id: users.editor.id }, data: { mustChangePassword: false } });

  // A password change revokes every token
  assert.ok((await tokens.verifyApiToken(t3)).actor);
  await prisma.user.update({ where: { id: users.editor.id }, data: { sessionVersion: { increment: 1 } } });
  await denied(t3, /Invalid or expired/);

  // Removed from the workspace
  const t4 = await fresh();
  await prisma.workspaceMember.deleteMany({ where: { userId: users.editor.id, workspaceId: ws.id } });
  await denied(t4, /Invalid or expired/);
});

test("the request limit and the Settings and Team actions", async () => {
  for (let i = 0; i < tokens.REQUESTS_PER_MINUTE; i++) assert.equal(tokens.takeRequestSlot("tok", 1_000_000), true);
  assert.equal(tokens.takeRequestSlot("tok", 1_000_000), false);
  assert.equal(tokens.takeRequestSlot("tok", 1_000_000 + 61_000), true, "the window moves on");

  const ai = await import("@/app/actions/ai");
  const { ws, users } = await seedWorkspace(["editor", "admin"]);
  await loginAs(users.editor.id);
  assert.match((await ai.setWorkspaceAiAccessAction({}, form({ enabled: "1" }))).error ?? "", /Only admins/);
  await loginAs(users.admin.id);
  assert.match((await ai.setWorkspaceAiAccessAction({}, form({ enabled: "1" }))).ok ?? "", /allowed/);
  assert.equal((await prisma.workspace.findUniqueOrThrow({ where: { id: ws.id } })).aiAccess, true);

  await loginAs(users.editor.id);
  const created = await ai.createTokenAction({}, form({ name: "laptop", days: "7" }));
  assert.match(created.token ?? "", /^so_pat_/);
  const row = await prisma.apiToken.findFirstOrThrow({ where: { userId: users.editor.id } });
  assert.equal(Math.round((row.expiresAt.getTime() - row.createdAt.getTime()) / 86_400_000), 7);
  assert.equal((await ai.revokeTokenAction({}, form({ tokenId: row.id }))).error, undefined);
  assert.ok((await prisma.apiToken.findUniqueOrThrow({ where: { id: row.id } })).revokedAt);
  const audit = (await prisma.auditLog.findMany({ where: { workspaceId: ws.id }, orderBy: { createdAt: "asc" } })).map((a) => a.action);
  assert.deepEqual(audit, ["ai.access", "ai.token.create", "ai.token.revoke"]);

  delete process.env.MCP_ENABLED;
  assert.match((await ai.createTokenAction({}, form({ name: "x", days: "7" }))).error ?? "", /turned off/);
});
