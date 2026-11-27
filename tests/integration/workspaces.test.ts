// Workspaces: create (admins only), switch (members only), data follows the
// active workspace, inviting an existing account adds a membership, rename.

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

test("create, switch, scope, invite existing accounts, rename", async () => {
  const ws = await import("@/app/actions/workspaces");
  const users = await import("@/app/actions/users");
  const posts = await import("@/app/actions/posts");
  const { getWorkspaceContext } = await import("@/lib/auth/workspace");

  const a = await seedWorkspace(["admin", "editor"]);
  const stranger = await seedWorkspace(["admin"]);
  await loginAs(a.users.admin.id);
  assert.equal((await getWorkspaceContext())?.workspaceId, a.ws.id);

  // Editors can't create workspaces
  await loginAs(a.users.editor.id);
  assert.match((await ws.createWorkspaceAction({}, form({ name: "Nope" }))).error ?? "", /Only admins/);

  // Admin creates one: becomes its admin and it becomes active
  await loginAs(a.users.admin.id);
  assert.equal(await redirectTarget(ws.createWorkspaceAction({}, form({ name: "  Acme   Bakery " }))), "/accounts");
  const acme = await prisma.workspace.findFirstOrThrow({ where: { name: "Acme Bakery" } });
  const ctx = await getWorkspaceContext();
  assert.equal(ctx?.workspaceId, acme.id);
  assert.equal(ctx?.role, "admin");

  // Data follows the active workspace
  await posts.createPostAction({}, form({ body: "acme draft", mode: "draft" }));
  assert.equal((await prisma.post.findFirstOrThrow({ where: { body: "acme draft" } })).workspaceId, acme.id);

  // Switch back; can't switch into a workspace you're not in
  assert.equal(await redirectTarget(ws.switchWorkspaceAction(form({ workspaceId: a.ws.id }))), "/dashboard");
  assert.equal((await getWorkspaceContext())?.workspaceId, a.ws.id);
  await redirectTarget(ws.switchWorkspaceAction(form({ workspaceId: stranger.ws.id })));
  assert.equal((await getWorkspaceContext())?.workspaceId, a.ws.id, "non-member switch ignored");

  // Inviting an existing account (the editor) into Acme adds a membership, no password needed
  await redirectTarget(ws.switchWorkspaceAction(form({ workspaceId: acme.id })));
  const editor = await prisma.user.findUniqueOrThrow({ where: { id: a.users.editor.id } });
  const added = await users.createUserAction({}, form({ email: editor.email, role: "approver" }));
  assert.match(added.ok ?? "", /existing account/);
  assert.match((await users.createUserAction({}, form({ email: editor.email, role: "viewer" }))).error ?? "", /already a member/);
  assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: editor.id } })).passwordHash, editor.passwordHash, "password untouched");

  // The editor now has two workspaces with different roles
  await loginAs(editor.id);
  assert.equal((await getWorkspaceContext())?.role, "editor", "defaults to their first workspace");
  await redirectTarget(ws.switchWorkspaceAction(form({ workspaceId: acme.id })));
  assert.equal((await getWorkspaceContext())?.role, "approver");

  // Rename: admins only, per workspace
  assert.match((await ws.renameWorkspaceAction({}, form({ name: "X" }))).error ?? "", /Only admins/);
  await loginAs(a.users.admin.id);
  await redirectTarget(ws.switchWorkspaceAction(form({ workspaceId: acme.id })));
  assert.equal((await ws.renameWorkspaceAction({}, form({ name: "Acme Bakery Co." }))).ok, "Workspace renamed.");
  assert.equal((await prisma.workspace.findUniqueOrThrow({ where: { id: acme.id } })).name, "Acme Bakery Co.");
  assert.equal((await prisma.workspace.findUniqueOrThrow({ where: { id: a.ws.id } })).name, a.ws.name, "other workspace unchanged");
});
