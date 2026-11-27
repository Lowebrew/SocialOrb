// Inbox conversations: messages group into threads (Reddit PMs by message thread,
// comment replies by post + author); assign / reply / resolve / reopen / read act
// on the whole thread; replies answer the newest message; a new message joins its
// thread's assignee and reopens it; badges count conversations.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { form, loginAs, seedWorkspace, setup } from "./helpers";

const env = setup();

let prisma: typeof import("@/lib/db/client").prisma;
before(async () => {
  ({ prisma } = await import("@/lib/db/client"));
  process.env.REDDIT_CLIENT_ID = "r-id";
  process.env.REDDIT_CLIENT_SECRET = "r-secret";
});
after(async () => {
  await prisma.$disconnect();
  env.cleanup();
});

type Child = { kind: "t1" | "t4"; data: Record<string, unknown> };
const now = Math.floor(Date.now() / 1000);
const pm = (name: string, first: string | null, author: string, body: string, ago: number): Child => ({
  kind: "t4",
  data: { name, first_message_name: first, author, body, created_utc: now - ago, was_comment: false },
});
const comment = (name: string, post: string, author: string, body: string, ago: number): Child => ({
  kind: "t1",
  data: { name, author, body, created_utc: now - ago, was_comment: true, context: `/r/shop/comments/${post}/title/${name.slice(3)}/?context=3` },
});

test("conversations group, triage applies per thread, replies answer the newest message", async () => {
  const { syncInboxForAccount } = await import("@/lib/core/sync");
  const { matchingThreads, countThreads } = await import("@/lib/core/inbox-threads");
  const inbox = await import("@/app/actions/inbox");
  const { GET: badges } = await import("@/app/api/notifications/route");
  const { encryptCreds } = await import("@/lib/crypto/tokens");

  const { users, ws } = await seedWorkspace(["admin", "editor"], []);
  const other = await seedWorkspace(["admin"], []);
  const acct = await prisma.socialAccount.create({
    data: {
      workspaceId: ws.id, network: "reddit", externalId: "t2_me", handle: "shopbot", displayName: "shopbot", capabilitiesJson: "{}",
      encryptedCreds: encryptCreds({ refreshToken: "refresh" }),
    },
  });

  let inboxChildren: Child[] = [
    pm("t4_a", null, "bob", "hi, question about my order", 500),
    pm("t4_b", "t4_a", "bob", "you there?", 400),
    comment("t1_c1", "p1", "carol", "love this", 300),
    comment("t1_c2", "p1", "carol", "where can I buy it?", 200),
    comment("t1_c3", "p1", "dave", "same question", 100),
  ];
  const replies: Record<string, string>[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input);
    const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200, headers: { "content-type": "application/json" } });
    if (url === "https://www.reddit.com/api/v1/access_token") return json({ access_token: "access" });
    if (url.startsWith("https://oauth.reddit.com/message/inbox")) return json({ data: { children: inboxChildren } });
    if (url === "https://oauth.reddit.com/api/comment") {
      replies.push(Object.fromEntries(init.body as URLSearchParams));
      return json({ json: { errors: [] } });
    }
    throw new Error(`unexpected fetch ${url}`);
  }) as typeof fetch;

  const item = (externalId: string) => prisma.inboxItem.findFirstOrThrow({ where: { socialAccountId: acct.id, externalId } });
  const scope = { account: { workspaceId: ws.id } };

  try {
    // 5 messages -> 3 conversations: bob's PM thread, carol's comments on p1, dave's comment on p1
    assert.equal(await syncInboxForAccount(acct), 5);
    assert.equal((await item("t4_b")).threadKey, "pm:t4_a");
    assert.equal((await item("t1_c2")).threadKey, "post:p1:carol");
    assert.equal(await countThreads(scope), 3);

    // Assign bob's thread (via its OLDER message): both messages assigned; badge counts 1 conversation
    await loginAs(users.admin.id);
    const a = await item("t4_a");
    assert.deepEqual(await inbox.assignInboxItemAction({}, form({ id: a.id, assigneeId: users.editor.id })), {});
    assert.equal(await prisma.inboxItem.count({ where: { threadKey: "pm:t4_a", assignedToId: users.editor.id } }), 2);
    await loginAs(users.editor.id);
    assert.equal(((await (await badges()).json()) as { inbox: number }).inbox, 1);

    // Reply (sent from the older message's card) answers the NEWEST message and resolves the thread
    const r = await inbox.replyToInboxItemAction({}, form({ id: a.id, body: "Shipped today!" }));
    assert.equal(r.ok, "Reply sent.", r.error);
    assert.deepEqual(replies.map((x) => x.thing_id), ["t4_b"]);
    assert.equal((await item("t4_b")).replyText, "Shipped today!");
    assert.equal((await item("t4_a")).replyText, null);
    assert.equal(await prisma.inboxItem.count({ where: { threadKey: "pm:t4_a", resolvedAt: null } }), 0);
    assert.equal(((await (await badges()).json()) as { inbox: number }).inbox, 0);

    // A new message in bob's thread inherits the assignee and reopens it
    inboxChildren = [...inboxChildren, pm("t4_d", "t4_a", "bob", "thanks!", 10)];
    await syncInboxForAccount(acct);
    const d = await item("t4_d");
    assert.equal(d.threadKey, "pm:t4_a");
    assert.equal(d.assignedToId, users.editor.id);
    const openKeys = (await matchingThreads({ ...scope, resolvedAt: null })).map((t) => t.threadKey).sort();
    assert.deepEqual(openKeys, ["pm:t4_a", "post:p1:carol", "post:p1:dave"]);
    assert.equal(((await (await badges()).json()) as { inbox: number }).inbox, 1);
    assert.equal(await countThreads(scope), 3, "still 3 conversations, not 4");

    // Mark read / resolve / reopen act on carol's thread only
    const c1 = await item("t1_c1");
    await inbox.markReadAction({}, form({ id: c1.id }));
    assert.equal(await prisma.inboxItem.count({ where: { threadKey: "post:p1:carol", isRead: true } }), 2);
    assert.equal((await item("t1_c3")).isRead, false);
    await inbox.setInboxResolvedAction({}, form({ id: c1.id, resolve: "1" }));
    assert.equal(await prisma.inboxItem.count({ where: { threadKey: "post:p1:carol", resolvedAt: { not: null } } }), 2);
    assert.equal((await item("t1_c3")).resolvedAt, null, "dave's conversation untouched");
    await inbox.setInboxResolvedAction({}, form({ id: c1.id, resolve: "0" }));
    assert.equal(await prisma.inboxItem.count({ where: { threadKey: "post:p1:carol", resolvedAt: null } }), 2);

    // The inbox page lists conversations with their whole history
    await loginAs(users.admin.id);
    const { default: InboxPage } = await import("@/app/(app)/inbox/page");
    const { renderToStaticMarkup } = await import("react-dom/server");
    // tsx compiles JSX with the classic runtime (tsconfig has jsx: preserve for Next).
    (globalThis as { React?: unknown }).React = await import("react");
    const html = renderToStaticMarkup(await InboxPage({ searchParams: Promise.resolve({}) }));
    assert.match(html, /Open <span[^>]*>3<\/span>/);
    assert.match(html, /3 messages/); // bob's thread
    assert.match(html, /hi, question about my order/);
    assert.match(html, /Shipped today!/); // our reply shown inline
    assert.match(html, /assigned to editor/);
    const resolvedHtml = renderToStaticMarkup(await InboxPage({ searchParams: Promise.resolve({ view: "resolved" }) }));
    assert.match(resolvedHtml, /Nothing matches these filters/);

    // Another workspace can't touch these conversations
    await loginAs(other.users.admin.id);
    assert.match((await inbox.setInboxResolvedAction({}, form({ id: c1.id, resolve: "1" }))).error ?? "", /not found/);
    assert.match((await inbox.assignInboxItemAction({}, form({ id: c1.id, assigneeId: "" }))).error ?? "", /not found/);
    assert.match((await inbox.replyToInboxItemAction({}, form({ id: c1.id, body: "x" }))).error ?? "", /not found/);
  } finally {
    globalThis.fetch = realFetch;
  }
});
