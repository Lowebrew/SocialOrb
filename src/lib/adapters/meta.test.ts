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
