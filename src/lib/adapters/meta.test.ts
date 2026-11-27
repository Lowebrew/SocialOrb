import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { facebookLiveAdapter, instagramLiveAdapter } from "./meta";

// Per-post metrics on Facebook and Instagram, including views from insights, against
// a mocked Graph API. A missing insights permission must not lose likes/comments.
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});
const acct = (network: "facebook" | "instagram") => ({
  id: "a", network, handle: "brand", displayName: "Brand", externalId: "123", creds: { pageToken: "tok" },
});

function mockGraph(routes: Record<string, unknown>) {
  const seen: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    assert.match(url.pathname, /^\/v25\.0\//);
    const key = url.pathname.replace("/v25.0", "") + (url.searchParams.get("metric") ? `?metric=${url.searchParams.get("metric")}` : "");
    seen.push(key);
    const body = routes[key];
    if (body === undefined) return Response.json({ error: { message: "(#10) Permission denied" } }, { status: 400 });
    return Response.json(body);
  }) as typeof fetch;
  return seen;
}

test("Facebook post metrics include views from post_media_view", async () => {
  const seen = mockGraph({
    "/p1": { reactions: { summary: { total_count: 12 } }, comments: { summary: { total_count: 3 } }, shares: { count: 2 } },
    "/p1/insights?metric=post_media_view": { data: [{ name: "post_media_view", period: "lifetime", values: [{ value: 456 }] }] },
    "/p2": { reactions: { summary: { total_count: 1 } }, comments: { summary: { total_count: 0 } } },
    // p2 insights: permission denied -> no views, engagement kept
  });
  const out = await facebookLiveAdapter.fetchPostMetrics!(acct("facebook"), ["p1", "p2", "gone"]);
  assert.deepEqual(out.p1, { likes: 12, replies: 3, reposts: 2, views: 456 });
  assert.deepEqual(out.p2, { likes: 1, replies: 0, reposts: 0 });
  assert.equal(out.gone, undefined);
  assert.ok(!seen.includes("/gone/insights?metric=post_media_view"), "no insights call for a missing post");
});

test("Instagram media metrics include views", async () => {
  mockGraph({
    "/m1": { like_count: 40, comments_count: 5 },
    "/m1/insights?metric=views": { data: [{ name: "views", period: "lifetime", values: [{ value: 1200 }] }] },
    "/m2": { like_count: 2, comments_count: 0 },
    "/m2/insights?metric=views": { data: [{ name: "views", total_value: { value: 77 } }] },
  });
  const out = await instagramLiveAdapter.fetchPostMetrics!(acct("instagram"), ["m1", "m2"]);
  assert.deepEqual(out.m1, { likes: 40, replies: 5, views: 1200 });
  assert.deepEqual(out.m2, { likes: 2, replies: 0, views: 77 });
});

// ---- Messenger / Instagram DMs ----
type Route = (url: URL, method: string) => Response | undefined;
function mockRoutes(route: Route) {
  const calls: { path: string; method: string; params: Record<string, string> }[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const method = init.method ?? "GET";
    calls.push({ path: url.pathname.replace("/v25.0", ""), method, params: Object.fromEntries(url.searchParams) });
    return route(url, method) ?? Response.json({ error: { message: "(#100) Unknown path" } }, { status: 400 });
  }) as typeof fetch;
  return calls;
}
const recent = (msAgo: number) => new Date(Date.now() - msAgo).toISOString();
const graphError = (message: string) => Response.json({ error: { message } }, { status: 400 });

test("Messenger DMs sync alongside comments, grouped by conversation", async () => {
  const calls = mockRoutes((url) => {
    const p = url.pathname.replace("/v25.0", "");
    if (p === "/123/feed") return Response.json({ data: [{ id: "123_9", comments: { data: [{ id: "c1", from: { id: "u1", name: "Ann" }, message: "Nice!", created_time: recent(1000) }] } }] });
    if (p === "/me/conversations") {
      return Response.json({
        data: [
          {
            id: "t_1",
            updated_time: recent(60_000),
            messages: {
              data: [
                { id: "m_3", message: "Thanks, we'll check", from: { id: "123", name: "Brand" }, created_time: recent(60_000) },
                { id: "m_2", message: "Where is my order?", from: { id: "psid1", name: "Bob" }, created_time: recent(120_000) },
                { id: "m_1", message: "", from: { id: "psid1", name: "Bob" }, created_time: recent(130_000) },
              ],
            },
          },
          { id: "t_old", updated_time: recent(30 * 86400_000), messages: { data: [{ id: "m_x", message: "old", from: { id: "psid2" }, created_time: recent(30 * 86400_000) }] } },
        ],
      });
    }
  });
  const items = await facebookLiveAdapter.fetchInbox(acct("facebook"));
  assert.equal(calls.find((c) => c.path === "/me/conversations")!.params.platform, "messenger");
  const dms = items.filter((i) => i.kind === "dm");
  assert.equal(items.filter((i) => i.kind === "comment").length, 1);
  assert.deepEqual(dms.map((d) => [d.externalId, d.threadKey, d.author, d.body]), [
    ["msgr:psid1:m_2", "msgr:t_1", "Bob", "Where is my order?"],
    ["msgr:psid1:m_1", "msgr:t_1", "Bob", "(attachment)"],
  ]);
});

test("without the messaging permission, comments still sync and the fix is explained", async () => {
  mockRoutes((url) => {
    const p = url.pathname.replace("/v25.0", "");
    if (p === "/m/media" || p === "/123/media") return Response.json({ data: [{ id: "media1", comments: { data: [{ id: "k1", from: { id: "x", username: "cat" }, text: "wow", timestamp: recent(1000) }] } }] });
    if (p === "/me/conversations") return graphError("(#200) Requires instagram_manage_messages permission to manage the object");
  });
  await assert.rejects(instagramLiveAdapter.fetchInbox(acct("instagram")), (err: Error & { items?: unknown[] }) => {
    assert.match(err.message, /Instagram DMs aren't available yet: Meta must approve the instagram_manage_messages permission/);
    assert.equal(err.items?.length, 1, "the comment is kept");
    return true;
  });
});

test("DM replies go to the sender; outside 24 h the Human Agent tag is tried, then explained", async () => {
  let window = "open";
  const calls = mockRoutes((url, method) => {
    if (url.pathname.endsWith("/me/messages") && method === "POST") {
      if (window === "open") return Response.json({ recipient_id: "psid1", message_id: "m_9" });
      if (window === "tagged-ok" && url.searchParams.get("tag") === "HUMAN_AGENT") return Response.json({ message_id: "m_10" });
      return graphError("(#10) This message is sent outside of allowed window.");
    }
  });
  await facebookLiveAdapter.reply(acct("facebook"), "msgr:psid1:m_2", "On its way!");
  const sent = calls.find((c) => c.path === "/me/messages")!;
  assert.deepEqual(JSON.parse(sent.params.recipient), { id: "psid1" });
  assert.deepEqual(JSON.parse(sent.params.message), { text: "On its way!" });
  assert.equal(sent.params.messaging_type, "RESPONSE");

  window = "tagged-ok";
  calls.length = 0;
  await instagramLiveAdapter.reply(acct("instagram"), "igdm:igsid7:aWdf", "Late reply");
  assert.deepEqual(calls.map((c) => c.params.messaging_type), ["RESPONSE", "MESSAGE_TAG"]);

  window = "closed";
  await assert.rejects(facebookLiveAdapter.reply(acct("facebook"), "msgr:psid1:m_2", "Too late"), /within 24 hours/);

  // Comment replies are unchanged.
  calls.length = 0;
  window = "open";
  mockRoutes((url, method) => (url.pathname.endsWith("/c1/comments") && method === "POST" ? Response.json({ id: "r1" }) : undefined));
  await facebookLiveAdapter.reply(acct("facebook"), "c1", "Thanks Ann");
});
