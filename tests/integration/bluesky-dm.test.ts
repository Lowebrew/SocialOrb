// Bluesky DMs: the inbox sync also reads recently active chat conversations (via the
// PDS with the bsky_chat proxy header), keeps only incoming messages, and replying
// to a DM sends into that conversation. An app password without DM access keeps
// replies/mentions syncing and records a clear fix on the account, without logging
// in again.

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

const ME = "did:plc:brandbrandbrandbrandbran";
const ALICE = "did:plc:alicealicealicealicealic";
const iso = (msAgo: number) => new Date(Date.now() - msAgo).toISOString();
const DAY = 86400_000;

type Call = { path: string; proxy: string | null; body?: unknown };

test("Bluesky DMs sync into the inbox, replies go to the conversation, missing DM access is explained", async () => {
  const { syncInboxForAccount } = await import("@/lib/core/sync");
  const inbox = await import("@/app/actions/inbox");
  const { encryptCreds } = await import("@/lib/crypto/tokens");
  const { users, ws } = await seedWorkspace(["editor"], []);
  const acct = await prisma.socialAccount.create({
    data: {
      workspaceId: ws.id, network: "bluesky", externalId: ME, handle: "brand.bsky.social", displayName: "Brand", capabilitiesJson: "{}",
      encryptedCreds: encryptCreds({ identifier: "brand.bsky.social", password: "app-pass" }),
    },
  });

  const calls: Call[] = [];
  let chatAllowed = true;
  const member = (did: string, handle: string) => ({ did, handle });
  const msg = (id: string, did: string, text: string, msAgo: number) => ({
    $type: "chat.bsky.convo.defs#messageView", id, rev: `r${id}`, text, sender: { did }, sentAt: iso(msAgo),
  });
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = input instanceof Request ? input : new Request(input, init);
    const url = new URL(req.url);
    const path = url.pathname.replace("/xrpc/", "");
    const body = req.method === "POST" ? JSON.parse((await req.text()) || "null") : undefined;
    calls.push({ path, proxy: req.headers.get("atproto-proxy"), body });
    const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });

    if (path === "com.atproto.server.createSession") {
      return json({ accessJwt: "access", refreshJwt: "refresh", handle: "brand.bsky.social", did: ME, active: true });
    }
    if (path === "app.bsky.notification.listNotifications") return json({ notifications: [] });
    if (path.startsWith("chat.bsky.") && !chatAllowed) return json({ error: "InvalidToken", message: "Bad token method" }, 400);
    if (path === "chat.bsky.convo.listConvos") {
      return json({
        convos: [
          { id: "c1", rev: "1", members: [member(ME, "brand.bsky.social"), member(ALICE, "alice.bsky.social")], lastMessage: msg("m2", ME, "hi alice", 60_000), muted: false, unreadCount: 0 },
          { id: "c2", rev: "1", members: [member(ME, "brand.bsky.social"), member(ALICE, "alice.bsky.social")], lastMessage: msg("x1", ALICE, "ancient", 30 * DAY), muted: false, unreadCount: 1 },
        ],
      });
    }
    if (path === "chat.bsky.convo.getMessages") {
      assert.equal(url.searchParams.get("convoId"), "c1", "stale conversations aren't read");
      return json({
        messages: [
          msg("m2", ME, "hi alice", 60_000), // ours: skipped
          msg("m1", ALICE, "Do you ship to Canada?", 120_000),
          msg("m0", ALICE, "from last month", 20 * DAY), // older than the lookback: skipped
          { $type: "chat.bsky.convo.defs#deletedMessageView", id: "d1", rev: "rd1", sender: { did: ALICE }, sentAt: iso(90_000) },
        ],
      });
    }
    if (path === "chat.bsky.convo.sendMessage") {
      return json({ id: "m3", rev: "r3", text: (body as { message: { text: string } }).message.text, sender: { did: ME }, sentAt: iso(0) });
    }
    throw new Error(`unexpected fetch ${req.method} ${url}`);
  }) as typeof fetch;

  try {
    // Sync: one incoming DM, read through the chat proxy
    assert.equal(await syncInboxForAccount(acct), 1);
    const items = await prisma.inboxItem.findMany({ where: { socialAccountId: acct.id } });
    assert.equal(items.length, 1);
    const dm = items[0];
    assert.equal(dm.kind, "dm");
    assert.equal(dm.externalId, "chat:c1:m1");
    assert.equal(dm.author, "alice.bsky.social");
    assert.equal(dm.body, "Do you ship to Canada?");
    assert.equal(dm.permalink, "https://bsky.app/messages/c1");
    assert.ok(calls.filter((c) => c.path.startsWith("chat.")).every((c) => c.proxy === "did:web:api.bsky.chat#bsky_chat"));
    assert.equal((await prisma.socialAccount.findUniqueOrThrow({ where: { id: acct.id } })).syncError, null);

    // Reply goes into the conversation and resolves the item
    await loginAs(users.editor.id);
    const r = await inbox.replyToInboxItemAction({}, form({ id: dm.id, body: "Yes, we do!" }));
    assert.equal(r.ok, "Reply sent.", r.error);
    const sent = calls.find((c) => c.path === "chat.bsky.convo.sendMessage")!;
    assert.equal(sent.proxy, "did:web:api.bsky.chat#bsky_chat");
    assert.deepEqual(sent.body, { convoId: "c1", message: { text: "Yes, we do!" } });
    assert.ok((await prisma.inboxItem.findUniqueOrThrow({ where: { id: dm.id } })).resolvedAt);

    // Re-syncing doesn't duplicate
    await syncInboxForAccount(acct);
    assert.equal(await prisma.inboxItem.count({ where: { socialAccountId: acct.id } }), 1);

    // App password without DM access: sync still succeeds, the account explains the fix,
    // and the refusal isn't mistaken for a dead session (no extra login)
    chatAllowed = false;
    const logins = () => calls.filter((c) => c.path === "com.atproto.server.createSession").length;
    const before = logins();
    assert.equal(await syncInboxForAccount(acct), 0);
    const warned = await prisma.socialAccount.findUniqueOrThrow({ where: { id: acct.id } });
    assert.match(warned.syncError ?? "", /Allow access to your direct messages/);
    assert.equal(logins(), before, "no re-login");

    // Replying to a DM without access gives the same guidance
    const item2 = await prisma.inboxItem.create({
      data: { socialAccountId: acct.id, network: "bluesky", kind: "dm", externalId: "chat:c1:m9", threadKey: "chat:c1", author: "alice.bsky.social", body: "?" },
    });
    const r2 = await inbox.replyToInboxItemAction({}, form({ id: item2.id, body: "hello" }));
    assert.match(r2.error ?? "", /Allow access to your direct messages/);
    assert.equal(logins(), before, "no re-login on reply either");

    // Access granted again: the warning clears on the next sync
    chatAllowed = true;
    await syncInboxForAccount(acct);
    assert.equal((await prisma.socialAccount.findUniqueOrThrow({ where: { id: acct.id } })).syncError, null);
  } finally {
    globalThis.fetch = realFetch;
  }
});
