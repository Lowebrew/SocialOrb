// Passwords and sessions: forced change for temporary passwords, the change
// itself, session revocation, admin resets, and workspace-scoped audit entries.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { form, loginAs, seedWorkspace, setup } from "./helpers";

const env = setup();

let prisma: typeof import("@/lib/db/client").prisma;
before(async () => {
  ({ prisma } = await import("@/lib/db/client"));
});
after(async () => {
  await prisma.$disconnect();
  env.cleanup();
});

// Next's redirect() throws; return where it was going.
async function redirectTarget(p: Promise<unknown>): Promise<string | null> {
  try {
    await p;
    return null;
  } catch (err) {
    const digest = (err as { digest?: string }).digest ?? "";
    if (!digest.startsWith("NEXT_REDIRECT")) throw err;
    return digest.split(";")[2];
  }
}

test("temporary passwords must be changed; changing revokes other sessions", async () => {
  const users = await import("@/app/actions/users");
  const account = await import("@/app/actions/account");
  const posts = await import("@/app/actions/posts");
  const auth = await import("@/app/actions/auth");
  const { getSessionUser } = await import("@/lib/auth/session");

  const { ws, users: seeded } = await seedWorkspace(["admin"]);
  await loginAs(seeded.admin.id);
  const created = await users.createUserAction({}, form({ email: "new@test.local", name: "New", role: "editor", password: "temp-pass-1" }));
  assert.match(created.ok ?? "", /Invited/);
  const newbie = await prisma.user.findUniqueOrThrow({ where: { email: "new@test.local" } });
  assert.equal(newbie.mustChangePassword, true, "invited users get a temporary password");

  // Signing in with it lands on the change page, and actions are blocked meanwhile
  assert.equal(await redirectTarget(auth.loginAction({}, form({ email: "new@test.local", password: "temp-pass-1" }))), "/change-password");
  await loginAs(newbie.id);
  assert.equal((await posts.createPostAction({}, form({ body: "x", mode: "draft" }))).error, "Change your temporary password first.");

  // Rules
  const tries: [Record<string, string>, RegExp][] = [
    [{ current: "wrong-pass-0", next: "a-good-new-pass", confirm: "a-good-new-pass" }, /incorrect/],
    [{ current: "temp-pass-1", next: "short", confirm: "short" }, /at least 10/],
    [{ current: "temp-pass-1", next: "a-good-new-pass", confirm: "different-pass" }, /don't match/],
    [{ current: "temp-pass-1", next: "new@test.local", confirm: "new@test.local" }, /email/],
  ];
  for (const [fields, expected] of tries) assert.match((await account.changePasswordAction({}, form(fields))).error ?? "", expected);

  // Success: forced change redirects into the app, bumps the session version
  assert.equal(await redirectTarget(account.changePasswordAction({}, form({ current: "temp-pass-1", next: "a-good-new-pass", confirm: "a-good-new-pass" }))), "/dashboard");
  const changed = await prisma.user.findUniqueOrThrow({ where: { id: newbie.id } });
  assert.equal(changed.mustChangePassword, false);
  assert.equal(changed.sessionVersion, 1);

  // The pre-change token is revoked; a token at the new version works
  assert.equal(await getSessionUser(), null, "old session revoked");
  await loginAs(newbie.id, 1);
  assert.equal((await getSessionUser())?.id, newbie.id);
  assert.equal((await posts.createPostAction({}, form({ body: "now allowed", mode: "draft" }))).ok, "Draft saved.");

  // A voluntary change returns a message instead of redirecting
  const again = await account.changePasswordAction({}, form({ current: "a-good-new-pass", next: "another-good-pass", confirm: "another-good-pass" }));
  assert.match(again.ok ?? "", /signed out/);

  // Audit entries are scoped to the workspace
  const audit = await prisma.auditLog.findMany({ where: { workspaceId: ws.id } });
  assert.ok(audit.some((a) => a.action === "user.create"));
});

test("admin password reset forces a change and signs the user out everywhere", async () => {
  const users = await import("@/app/actions/users");
  const { getSessionUser } = await import("@/lib/auth/session");
  const { ws, users: seeded } = await seedWorkspace(["admin", "editor"]);
  const outsiderAdmin = (await seedWorkspace(["admin"])).users.admin;

  await loginAs(seeded.admin.id);
  assert.match((await users.resetPasswordAction({}, form({ userId: seeded.admin.id, password: "temp-pass-2" }))).error ?? "", /your own/);
  assert.match((await users.resetPasswordAction({}, form({ userId: seeded.editor.id, password: "short" }))).error ?? "", /at least 8/);
  assert.match((await users.resetPasswordAction({}, form({ userId: seeded.editor.id, password: "temp-pass-2" }))).ok ?? "", /Temporary password set/);

  const editor = await prisma.user.findUniqueOrThrow({ where: { id: seeded.editor.id } });
  assert.equal(editor.mustChangePassword, true);
  assert.equal(editor.sessionVersion, 1);
  await loginAs(seeded.editor.id);
  assert.equal(await getSessionUser(), null, "editor's existing session revoked");

  await loginAs(outsiderAdmin.id);
  assert.match((await users.resetPasswordAction({}, form({ userId: seeded.editor.id, password: "temp-pass-3" }))).error ?? "", /not a member/);

  const reset = await prisma.auditLog.findFirstOrThrow({ where: { action: "user.password_reset" } });
  assert.equal(reset.workspaceId, ws.id);
});
