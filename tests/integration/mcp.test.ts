// The MCP endpoint end to end, driven by the official MCP client: what an AI
// assistant can see and do, and everything it must not be able to do.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { form, inHours, loginAs, seedWorkspace, setup } from "./helpers";

const env = setup();
process.env.MCP_ENABLED = "1";

let prisma: typeof import("@/lib/db/client").prisma;
let route: typeof import("@/app/api/mcp/route");
let tokens: typeof import("@/lib/ai/tokens");
before(async () => {
  ({ prisma } = await import("@/lib/db/client"));
  route = await import("@/app/api/mcp/route");
  tokens = await import("@/lib/ai/tokens");
});
after(async () => {
  delete process.env.MCP_ENABLED;
  await prisma.$disconnect();
  env.cleanup();
});

const URL_ = "http://socialorb.test/api/mcp";
const callRoute = (input: string | URL | Request, init?: RequestInit) => route.POST(new Request(input, init));

async function connect(token: string) {
  const client = new Client({ name: "test-assistant", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(URL_), {
    fetch: (input, init) => (init?.method === "POST" ? callRoute(input, init) : route.GET(new Request(input, init))),
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  await client.connect(transport);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const res = await client.callTool({ name, arguments: args });
    const text = (res.content as { type: string; text: string }[]).map((c) => c.text).join("");
    return { error: res.isError ? text : undefined, data: res.isError ? undefined : JSON.parse(text), raw: text };
  };
  return { client, call };
}

async function workspaceWithToken(role: string) {
  const seeded = await seedWorkspace([role, "approver"], ["nextdoor", "reddit"]);
  await prisma.workspace.update({ where: { id: seeded.ws.id }, data: { aiAccess: true } });
  const res = await tokens.createApiToken({ userId: seeded.users[role].id, workspaceId: seeded.ws.id, name: "t", days: 30 });
  assert.ok("token" in res);
  return { ...seeded, token: res.token };
}

test("the endpoint is hidden when off and requires a valid token", async () => {
  const post = (headers: Record<string, string> = {}) =>
    callRoute(URL_, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...headers }, body: "{}" });

  delete process.env.MCP_ENABLED;
  assert.equal((await post()).status, 404);
  process.env.MCP_ENABLED = "1";

  const missing = await post();
  assert.equal(missing.status, 401);
  assert.match(missing.headers.get("www-authenticate") ?? "", /^Bearer realm="SocialOrb"/);
  const bad = await post({ Authorization: "Bearer so_pat_wrong" });
  assert.equal(bad.status, 401);
  assert.match(bad.headers.get("www-authenticate") ?? "", /error="invalid_token"/);

  const { ws, token } = await workspaceWithToken("editor");
  await prisma.workspace.update({ where: { id: ws.id }, data: { aiAccess: false } });
  assert.equal((await post({ Authorization: `Bearer ${token}` })).status, 401, "the workspace blocked AI");
});

test("an editor's assistant drafts, edits and submits, but can't publish or touch anything else", async () => {
  const { ws, users, accounts, token } = await workspaceWithToken("editor");
  const [nextdoor, reddit] = accounts;
  const { client, call } = await connect(token);

  const names = (await client.listTools()).tools.map((t) => t.name).sort();
  assert.deepEqual(names, [
    "create_draft", "get_analytics", "get_post", "list_accounts", "list_conversations", "list_posts", "submit_for_approval", "suggest_reply", "update_draft",
  ]);

  const listed = await call("list_accounts");
  assert.deepEqual(listed.data.map((a: { network: string }) => a.network), ["nextdoor", "reddit"]);
  assert.equal(listed.data[1].needs, "a subreddit and a title");
  assert.doesNotMatch(listed.raw, /encryptedCreds|creds|stub/i, "no stored credentials");

  // Create a draft: it is marked as written by AI, and nothing is published
  const created = await call("create_draft", { body: "AI idea", accountIds: [nextdoor.id] });
  assert.equal(created.error, undefined);
  const postId = created.data.postId;
  let post = await prisma.post.findUniqueOrThrow({ where: { id: postId }, include: { targets: true } });
  assert.deepEqual([post.status, post.source, post.authorId, post.targets.length], ["draft", "ai", users.editor.id, 1]);

  // Partial edit keeps what wasn't given
  assert.equal((await call("update_draft", { postId, body: "AI idea v2" })).error, undefined);
  post = await prisma.post.findUniqueOrThrow({ where: { id: postId }, include: { targets: true } });
  assert.deepEqual([post.body, post.targets.map((t) => t.socialAccountId)], ["AI idea v2", [nextdoor.id]]);

  // Validation still applies: Reddit needs a subreddit and title to go for approval
  await call("update_draft", { postId, accountIds: [nextdoor.id, reddit.id] });
  assert.match((await call("submit_for_approval", { postId })).error ?? "", /subreddit and a title/);
  await call("update_draft", { postId, reddit: { subreddit: "test", title: "Hello" }, scheduledAt: inHours(5) });
  const submitted = await call("submit_for_approval", { postId });
  assert.equal(submitted.data.status, "pending_approval");
  const pending = await prisma.post.findUniqueOrThrow({ where: { id: postId }, include: { approvals: true } });
  assert.equal(pending.status, "pending_approval");
  assert.deepEqual(pending.approvals.map((a) => a.status), ["pending"]);
  assert.equal(JSON.parse(pending.configJson).reddit.subreddit, "test");

  // Once submitted it is out of the assistant's hands
  assert.match((await call("update_draft", { postId, body: "sneaky" })).error ?? "", /only edit drafts/);
  assert.match((await call("submit_for_approval", { postId })).error ?? "", /only edit drafts/);

  // A person's scheduled post can't be changed either
  await loginAs(users.editor.id);
  const posts = await import("@/app/actions/posts");
  await posts.createPostAction({}, form({ body: "human scheduled", mode: "schedule", accountIds: nextdoor.id, scheduledAt: inHours(3) }));
  const human = await prisma.post.findFirstOrThrow({ where: { body: "human scheduled" } });
  assert.match((await call("update_draft", { postId: human.id, body: "changed by AI" })).error ?? "", /only edit drafts/);
  assert.equal((await prisma.post.findUniqueOrThrow({ where: { id: human.id } })).body, "human scheduled");

  // A person's draft it edits is labelled as AI-touched
  await posts.createPostAction({}, form({ body: "human draft", mode: "draft", accountIds: nextdoor.id }));
  const humanDraft = await prisma.post.findFirstOrThrow({ where: { body: "human draft" } });
  assert.equal(humanDraft.source, "person");
  assert.equal((await call("update_draft", { postId: humanDraft.id, body: "human draft, polished" })).error, undefined);
  assert.equal((await prisma.post.findUniqueOrThrow({ where: { id: humanDraft.id } })).source, "ai");

  // Reads
  const one = await call("get_post", { postId });
  assert.equal(one.data.writtenBy, "ai assistant");
  assert.equal(one.data.lastApproval.status, "pending");
  assert.deepEqual((await call("list_posts", { status: "pending_approval" })).data.map((p: { id: string }) => p.id), [postId]);
  assert.equal((await call("get_analytics", { rangeDays: 7 })).data.rangeDays, 7);

  // Bypass attempts: unknown arguments and modes are ignored or rejected
  const sneaky = await call("create_draft", { body: "publish me", accountIds: [nextdoor.id], mode: "publish", status: "published" });
  const sneakyPost = await prisma.post.findUniqueOrThrow({ where: { id: sneaky.data.postId } });
  assert.equal(sneakyPost.status, "draft");
  assert.equal(await prisma.postTarget.count({ where: { status: "published", post: { workspaceId: ws.id } } }), 0, "nothing was published");

  // Workspace isolation
  const other = await seedWorkspace(["admin"], ["nextdoor"]);
  const foreign = await prisma.post.create({ data: { workspaceId: other.ws.id, authorId: other.users.admin.id, body: "secret", status: "draft" } });
  assert.equal((await call("get_post", { postId: foreign.id })).error, "Post not found.");
  assert.equal((await call("update_draft", { postId: foreign.id, body: "x" })).error, "Post not found.");
  assert.match((await call("create_draft", { body: "x", accountIds: [other.accounts[0].id] })).error ?? "", /aren't available/);
  assert.doesNotMatch((await call("list_posts")).raw, /secret/);
  await client.close();
});

test("clients on the 2025 protocol work too (stateless)", async () => {
  const { accounts, token } = await workspaceWithToken("editor");
  const rpc = async (id: number, method: string, params: unknown) => {
    const res = await callRoute(URL_, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "MCP-Protocol-Version": "2025-06-18",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
    });
    const text = await res.text();
    const json = text.startsWith("{") ? text : (text.split("\n").find((l) => l.startsWith("data: ")) ?? "").slice(6);
    return { status: res.status, body: JSON.parse(json) };
  };
  const init = await rpc(1, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "old-client", version: "1" } });
  assert.equal(init.status, 200);
  assert.equal(init.body.result.serverInfo.name, "socialorb");
  assert.match(init.body.result.instructions, /cannot publish/);
  const call = await rpc(2, "tools/call", { name: "create_draft", arguments: { body: "from an older client", accountIds: [accounts[0].id] } });
  assert.equal(call.status, 200, JSON.stringify(call.body));
  assert.equal(JSON.parse(call.body.result.content[0].text).status, "draft");
});

test("the post service refuses AI publishing and scheduling directly", async () => {
  const { createPost, updatePost } = await import("@/lib/core/posts");
  const { ws, users, accounts } = await seedWorkspace(["admin"]);
  const ai = { userId: users.admin.id, workspaceId: ws.id, role: "admin", via: "ai" as const };
  for (const mode of ["publish", "schedule"] as const) {
    const res = await createPost(ai, { body: "x", mode, accountIds: [accounts[0].id], scheduledAt: inHours(2) });
    assert.match(res.error ?? "", /only save drafts or submit/);
  }
  const draft = await createPost(ai, { body: "x", mode: "draft", accountIds: [accounts[0].id] });
  assert.ok(draft.error === undefined);
  assert.match((await updatePost(ai, draft.postId, { body: "x", mode: "publish", accountIds: [accounts[0].id] })).error ?? "", /only save drafts/);
  assert.equal(await prisma.post.count({ where: { workspaceId: ws.id, status: { not: "draft" } } }), 0);
});

test("suggested replies wait for a person, and viewers' assistants are read-only", async () => {
  const editor = await workspaceWithToken("editor");
  const inbox = await import("@/app/actions/inbox");
  await loginAs(editor.users.editor.id);
  await inbox.syncInboxAction({}, form({}));
  const { call } = await connect(editor.token);

  const listed = await call("list_conversations", { view: "all" });
  assert.ok(listed.data.conversations.length > 0);
  const itemId = listed.data.conversations[0].itemId;
  assert.equal((await call("suggest_reply", { itemId, text: "Thanks for reaching out!" })).error, undefined);
  const item = await prisma.inboxItem.findUniqueOrThrow({ where: { id: itemId } });
  assert.deepEqual([item.suggestedReply, item.suggestedReplyById, item.repliedAt], ["Thanks for reaching out!", editor.users.editor.id, null]);
  assert.equal((await call("list_conversations", { view: "all" })).data.conversations[0].suggestedReply, "Thanks for reaching out!");

  // A person sends it (edited): the suggestion is cleared
  assert.equal((await inbox.replyToInboxItemAction({}, form({ id: itemId, body: "Thanks for reaching out, we'll DM you." }))).ok, "Reply sent.");
  assert.equal((await prisma.inboxItem.findUniqueOrThrow({ where: { id: itemId } })).suggestedReply, null);

  // Someone else's conversation
  const other = await seedWorkspace(["admin"], ["reddit"]);
  await loginAs(other.users.admin.id);
  await inbox.syncInboxAction({}, form({}));
  const foreign = await prisma.inboxItem.findFirstOrThrow({ where: { socialAccountId: other.accounts[0].id } });
  assert.equal((await call("suggest_reply", { itemId: foreign.id, text: "hi" })).error, "Inbox item not found.");

  // A viewer's assistant can read but not write
  const viewer = await workspaceWithToken("viewer");
  const v = await connect(viewer.token);
  assert.ok(Array.isArray((await v.call("list_accounts")).data));
  assert.match((await v.call("create_draft", { body: "x", accountIds: [] })).error ?? "", /read-only/);
  assert.match((await v.call("suggest_reply", { itemId, text: "x" })).error ?? "", /read-only|not found/);
});
