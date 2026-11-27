// Inbox triage: assignment (members only, workspace-scoped), resolve/reopen,
// replying resolves, and the sidebar notification counts.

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

test("assign, resolve, reply and notification counts", async () => {
  const inbox = await import("@/app/actions/inbox");
  const { GET: notifications } = await import("@/app/api/notifications/route");
  const { users, accounts, ws } = await seedWorkspace(["editor", "approver", "viewer"], ["reddit"]);
  const other = await seedWorkspace(["admin"], ["reddit"]);

  // Pull the stub's sample items into both workspaces
  await loginAs(users.editor.id);
  assert.equal((await inbox.syncInboxAction({}, form({}))).ok, "Inbox synced.");
  await loginAs(other.users.admin.id);
  await inbox.syncInboxAction({}, form({}));
  const item = await prisma.inboxItem.findFirstOrThrow({ where: { socialAccountId: accounts[0].id } });
  const foreign = await prisma.inboxItem.findFirstOrThrow({ where: { socialAccountId: other.accounts[0].id } });

  await loginAs(users.editor.id);
  assert.equal((await inbox.assignInboxItemAction({}, form({ id: item.id, assigneeId: users.approver.id }))).error, undefined);
  assert.equal((await prisma.inboxItem.findUniqueOrThrow({ where: { id: item.id } })).assignedToId, users.approver.id);
  assert.match((await inbox.assignInboxItemAction({}, form({ id: item.id, assigneeId: other.users.admin.id }))).error ?? "", /isn't a member/);
  assert.match((await inbox.assignInboxItemAction({}, form({ id: foreign.id, assigneeId: users.editor.id }))).error ?? "", /not found/, "other workspace's item");
  await loginAs(users.viewer.id);
  assert.match((await inbox.assignInboxItemAction({}, form({ id: item.id, assigneeId: "" }))).error ?? "", /read-only/);

  // Approver sees one assigned item and the pending-approval count
  await prisma.post.create({ data: { workspaceId: ws.id, authorId: users.editor.id, body: "pls approve", status: "pending_approval" } });
  await loginAs(users.approver.id);
  assert.deepEqual(await (await notifications()).json(), { inbox: 1, approvals: 1 });
  await loginAs(users.editor.id);
  assert.deepEqual(await (await notifications()).json(), { inbox: 0, approvals: 0 }, "editors don't approve");

  // Resolve / reopen
  await inbox.setInboxResolvedAction({}, form({ id: item.id, resolve: "1" }));
  let row = await prisma.inboxItem.findUniqueOrThrow({ where: { id: item.id } });
  assert.ok(row.resolvedAt);
  assert.equal(row.resolvedById, users.editor.id);
  await loginAs(users.approver.id);
  assert.deepEqual(await (await notifications()).json(), { inbox: 0, approvals: 1 }, "resolved items drop off the badge");
  await inbox.setInboxResolvedAction({}, form({ id: item.id, resolve: "0" }));
  assert.equal((await prisma.inboxItem.findUniqueOrThrow({ where: { id: item.id } })).resolvedAt, null);

  // Replying resolves it
  assert.equal((await inbox.replyToInboxItemAction({}, form({ id: item.id, body: "Thanks!" }))).ok, "Reply sent.");
  row = await prisma.inboxItem.findUniqueOrThrow({ where: { id: item.id } });
  assert.ok(row.repliedAt && row.resolvedAt);
  assert.equal(row.resolvedById, users.approver.id);

  await loginAs(null);
  assert.equal((await notifications()).status, 401);
});
