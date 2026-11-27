// Twitch chat → inbox over EventSub WebSocket (fake socket + fake Helix): subscribes
// on welcome, saves @mentions / replies-to-us / whispers (ignores other chat and our
// own messages), replies go back as chat replies or whispers, session_reconnect
// swaps sockets without re-subscribing, denied access is explained on the account,
// and disconnected accounts lose their connection.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { form, loginAs, seedWorkspace, setup } from "./helpers";

const env = setup();

let prisma: typeof import("@/lib/db/client").prisma;
before(async () => {
  ({ prisma } = await import("@/lib/db/client"));
  process.env.TWITCH_CLIENT_ID = "tw-id";
  process.env.TWITCH_CLIENT_SECRET = "tw-secret";
});
after(async () => {
  const { stopTwitchChat } = await import("@/lib/core/twitch-chat");
  stopTwitchChat();
  await prisma.$disconnect();
  env.cleanup();
});

class FakeSocket {
  static all: FakeSocket[] = [];
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;
  constructor(public url: string) {
    FakeSocket.all.push(this);
  }
  emit(type: string, payload: unknown, subscriptionType?: string) {
    this.onmessage?.({ data: JSON.stringify({ metadata: { message_type: type, subscription_type: subscriptionType }, payload }) });
  }
  close() {
    this.closed = true;
  }
}

const ME = "1001";
const until = async (cond: () => boolean | Promise<boolean>, what: string) => {
  for (let i = 0; i < 100; i++) {
    if (await cond()) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.fail(`timed out waiting for ${what}`);
};

test("Twitch chat mentions and whispers flow into the inbox and replies flow back", async () => {
  const chat = await import("@/lib/core/twitch-chat");
  const { syncInboxForAccount } = await import("@/lib/core/sync");
  const inbox = await import("@/app/actions/inbox");
  const { encryptCreds } = await import("@/lib/crypto/tokens");
  const { users, ws } = await seedWorkspace(["editor"], []);
  const acct = await prisma.socialAccount.create({
    data: {
      workspaceId: ws.id, network: "twitch", externalId: ME, handle: "brandlive", displayName: "BrandLive", capabilitiesJson: "{}",
      encryptedCreds: encryptCreds({ accessToken: "tw-token", refreshToken: "r", expiresAt: String(Date.now() + 3600_000) }),
    },
  });

  const helix: { path: string; body: Record<string, unknown> }[] = [];
  let subscribeStatus = 202;
  const realFetch = globalThis.fetch;
  const realWs = globalThis.WebSocket;
  (globalThis as { WebSocket: unknown }).WebSocket = FakeSocket;
  globalThis.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    assert.equal(url.origin, "https://api.twitch.tv");
    helix.push({ path: url.pathname.replace("/helix", "") + url.search, body: JSON.parse(String(init.body ?? "{}")) });
    if (url.pathname.endsWith("/eventsub/subscriptions")) return Response.json({ data: [{}] }, { status: subscribeStatus });
    if (url.pathname.endsWith("/chat/messages")) return Response.json({ data: [{ message_id: "x", is_sent: true }] });
    if (url.pathname.endsWith("/whispers")) return new Response(null, { status: 204 });
    return Response.json({ message: "not found" }, { status: 404 });
  }) as typeof fetch;

  const chatEvent = (id: string, from: string, login: string, text: string, extra: Record<string, unknown> = {}) => ({
    subscription: { type: "channel.chat.message" },
    event: {
      broadcaster_user_id: ME, broadcaster_user_login: "brandlive", chatter_user_id: from, chatter_user_login: login,
      message_id: id, message: { text, fragments: [{ type: "text", text }] }, ...extra,
    },
  });
  const items = () => prisma.inboxItem.findMany({ where: { socialAccountId: acct.id }, orderBy: { createdAt: "asc" } });

  try {
    // Connect and subscribe on welcome
    await chat.reconcileTwitchChat();
    assert.equal(FakeSocket.all.length, 1);
    const sock = FakeSocket.all[0];
    assert.equal(sock.url, chat.EVENTSUB_WS_URL);
    sock.emit("session_welcome", { session: { id: "sess-1", keepalive_timeout_seconds: 10 } });
    await until(() => helix.filter((h) => h.path === "/eventsub/subscriptions").length === 2, "subscriptions");
    const subs = helix.filter((h) => h.path === "/eventsub/subscriptions").map((h) => h.body);
    assert.deepEqual(subs.map((s) => s.type), ["channel.chat.message", "user.whisper.message"]);
    assert.deepEqual(subs[0].condition, { broadcaster_user_id: ME, user_id: ME });
    assert.deepEqual(subs[0].transport, { method: "websocket", session_id: "sess-1" });

    // Only mentions of us, replies to us, and whispers are kept
    const mention = chatEvent("m1", "2002", "viewer1", "@brandlive when is the next stream?");
    (mention.event.message as { fragments: unknown[] }).fragments = [
      { type: "mention", text: "@brandlive", mention: { user_id: ME, user_login: "brandlive" } },
      { type: "text", text: " when is the next stream?" },
    ];
    sock.emit("notification", mention, "channel.chat.message");
    sock.emit("notification", chatEvent("m2", "2003", "viewer2", "gg everyone"), "channel.chat.message");
    sock.emit("notification", chatEvent("m3", ME, "brandlive", "@brandlive talking to myself"), "channel.chat.message");
    sock.emit("notification", chatEvent("m4", "2004", "viewer3", "agreed!", { reply: { parent_user_id: ME } }), "channel.chat.message");
    sock.emit("notification", {
      subscription: { type: "user.whisper.message" },
      event: { from_user_id: "2005", from_user_login: "fan5", to_user_id: ME, whisper_id: "w1", whisper: { text: "collab?" } },
    }, "user.whisper.message");
    await until(async () => (await items()).length === 3, "3 inbox items");
    const saved = await items();
    assert.deepEqual(saved.map((i) => [i.kind, i.externalId, i.author, i.body]).sort(), [
      ["dm", "whisper:2005:w1", "fan5", "collab?"],
      ["mention", "chat:m1", "viewer1", "@brandlive when is the next stream?"],
      ["mention", "chat:m4", "viewer3", "agreed!"],
    ].sort());
    assert.equal(saved.find((i) => i.externalId === "chat:m1")!.permalink, "https://www.twitch.tv/brandlive");

    // Replies: chat reply to the message, whisper back to the sender
    await loginAs(users.editor.id);
    const m1 = saved.find((i) => i.externalId === "chat:m1")!;
    assert.equal((await inbox.replyToInboxItemAction({}, form({ id: m1.id, body: "Friday 8pm!" }))).ok, "Reply sent.");
    assert.deepEqual(helix.find((h) => h.path === "/chat/messages")!.body, {
      broadcaster_id: ME, sender_id: ME, message: "Friday 8pm!", reply_parent_message_id: "m1",
    });
    const w1 = saved.find((i) => i.externalId === "whisper:2005:w1")!;
    assert.equal((await inbox.replyToInboxItemAction({}, form({ id: w1.id, body: "DM sent!" }))).ok, "Reply sent.");
    const wh = helix.find((h) => h.path.startsWith("/whispers"))!;
    assert.equal(wh.path, `/whispers?from_user_id=${ME}&to_user_id=2005`);
    assert.deepEqual(wh.body, { message: "DM sent!" });

    // session_reconnect: new socket at the given URL, swapped on welcome, no re-subscribe
    const subsBefore = helix.filter((h) => h.path === "/eventsub/subscriptions").length;
    sock.emit("session_reconnect", { session: { id: "sess-1", reconnect_url: "wss://eventsub.wss.twitch.tv/ws?id=next" } });
    assert.equal(FakeSocket.all.length, 2);
    const next = FakeSocket.all[1];
    assert.equal(next.url, "wss://eventsub.wss.twitch.tv/ws?id=next");
    next.emit("session_welcome", { session: { id: "sess-1", keepalive_timeout_seconds: 10 } });
    assert.equal(sock.closed, true, "old socket closed after the swap");
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(helix.filter((h) => h.path === "/eventsub/subscriptions").length, subsBefore, "no re-subscribe");
    next.emit("notification", {
      subscription: { type: "user.whisper.message" },
      event: { from_user_id: "2006", from_user_login: "fan6", whisper_id: "w2", whisper: { text: "hi" } },
    }, "user.whisper.message");
    await until(async () => (await items()).length === 4, "event on the new socket");

    // Disconnected account -> connection closed
    await prisma.socialAccount.update({ where: { id: acct.id }, data: { status: "disconnected" } });
    await chat.reconcileTwitchChat();
    assert.equal(next.closed, true);

    // Reconnected without chat access -> the account says how to fix it
    await prisma.socialAccount.update({ where: { id: acct.id }, data: { status: "connected" } });
    subscribeStatus = 403;
    await chat.reconcileTwitchChat();
    const third = FakeSocket.all.at(-1)!;
    third.emit("session_welcome", { session: { id: "sess-2", keepalive_timeout_seconds: 10 } });
    await until(async () => {
      await syncInboxForAccount(await prisma.socialAccount.findUniqueOrThrow({ where: { id: acct.id } }));
      return /grant chat access/.test((await prisma.socialAccount.findUniqueOrThrow({ where: { id: acct.id } })).syncError ?? "");
    }, "sync note about chat access");
  } finally {
    chat.stopTwitchChat();
    globalThis.fetch = realFetch;
    (globalThis as { WebSocket: unknown }).WebSocket = realWs;
  }
});
