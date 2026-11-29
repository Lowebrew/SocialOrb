// The services behind the server actions, called the way a non-web caller would:
// with an explicit actor and no session cookie. They must enforce roles and
// workspace boundaries on their own.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { loginAs, seedWorkspace, setup } from "./helpers";

const env = setup();

let prisma: typeof import("@/lib/db/client").prisma;
let posts: typeof import("@/lib/core/posts");
let inbox: typeof import("@/lib/core/inbox-threads");
before(async () => {
  ({ prisma } = await import("@/lib/db/client"));
  posts = await import("@/lib/core/posts");
  inbox = await import("@/lib/core/inbox-threads");
  await loginAs(null);
});
after(async () => {
  await prisma.$disconnect();
  env.cleanup();
});

test("post service checks the actor's role and workspace", async () => {
  const mine = await seedWorkspace(["editor", "viewer"]);
  const other = await seedWorkspace(["admin"]);
  const editor = { userId: mine.users.editor.id, workspaceId: mine.ws.id, role: "editor" };
  const viewer = { userId: mine.users.viewer.id, workspaceId: mine.ws.id, role: "viewer" };
  const outsider = { userId: other.users.admin.id, workspaceId: other.ws.id, role: "admin" };
  const request = { body: "from a service", mode: "approval" as const, accountIds: [mine.accounts[0].id] };

  assert.match((await posts.createPost(viewer, request)).error ?? "", /viewer is read-only/);
  assert.match((await posts.createPost(outsider, request)).error ?? "", /aren't available in this workspace/);
  assert.equal(await prisma.post.count(), 0, "refused requests write nothing");

  const saved = await posts.createPost(editor, request);
  assert.ok(saved.error === undefined);
  assert.equal(saved.mode, "approval");
  const post = await prisma.post.findUniqueOrThrow({ where: { id: saved.postId }, include: { approvals: true } });
  assert.equal(post.status, "pending_approval");
  assert.deepEqual(post.approvals.map((a) => [a.status, a.requestedById]), [["pending", editor.userId]]);

  const edit = { ...request, body: "changed", mode: "draft" as const };
  assert.match((await posts.updatePost(viewer, post.id, edit)).error ?? "", /can't edit posts/);
  assert.equal((await posts.updatePost(outsider, post.id, edit)).error, "Post not found.");
  assert.equal((await prisma.post.findUniqueOrThrow({ where: { id: post.id } })).body, "from a service");
});

test("conversation listing is workspace-scoped and never carries credentials", async () => {
  const mine = await seedWorkspace(["editor"], ["reddit"]);
  const other = await seedWorkspace(["editor"], ["reddit"]);
  const message = (socialAccountId: string, externalId: string, minutesAgo: number, extra = {}) =>
    prisma.inboxItem.create({
      data: {
        socialAccountId,
        network: "reddit",
        kind: "comment",
        externalId,
        threadKey: externalId.split("-")[0],
        author: "someone",
        body: externalId,
        createdAt: new Date(Date.now() - minutesAgo * 60_000),
        ...extra,
      },
    });
  await message(mine.accounts[0].id, "old-1", 60);
  await message(mine.accounts[0].id, "old-2", 5, { assignedToId: mine.users.editor.id });
  await message(mine.accounts[0].id, "new-1", 30);
  await message(mine.accounts[0].id, "done-1", 10, { resolvedAt: new Date() });
  await message(other.accounts[0].id, "secret-1", 1);

  const open = await inbox.listConversations(mine.ws.id, mine.users.editor.id, { view: "open" });
  assert.deepEqual(open.counts, { open: 2, mine: 1, unassigned: 2, resolved: 1, all: 3 });
  assert.deepEqual(open.conversations.map((c) => c.messages.map((m) => m.body)), [["old-1", "old-2"], ["new-1"]], "longest waiting first");
  assert.equal(open.conversations[0].assigneeId, mine.users.editor.id);
  assert.deepEqual(Object.keys(open.conversations[0].latest.account), ["handle"]);

  const resolved = await inbox.listConversations(mine.ws.id, mine.users.editor.id, { view: "resolved" });
  assert.deepEqual(resolved.conversations.map((c) => [c.latest.body, c.resolved]), [["done-1", true]]);
  assert.equal((await inbox.listConversations(mine.ws.id, mine.users.editor.id, { view: "all", limit: 1 })).conversations.length, 1);
});
