import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { redditLiveAdapter, resetRedditStateForTests } from "./reddit";

// Reddit rate limiting and access-token caching, against a mocked fetch.
const account = { id: "a1", network: "reddit" as const, handle: "me", displayName: "me", externalId: "t2_me", creds: { refreshToken: "r1" } };
const realFetch = globalThis.fetch;
let calls: string[] = [];
let next: { remaining?: number; reset?: number; status?: number }[] = [];

beforeEach(() => {
  resetRedditStateForTests();
  process.env.REDDIT_CLIENT_ID = "id";
  process.env.REDDIT_CLIENT_SECRET = "secret";
  calls = [];
  next = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    if (url.endsWith("/api/v1/access_token")) return Response.json({ access_token: "tok", expires_in: 86400 });
    const n = next.shift() ?? {};
    const headers: Record<string, string> = {};
    if (n.remaining !== undefined) headers["x-ratelimit-remaining"] = String(n.remaining);
    if (n.reset !== undefined) headers["x-ratelimit-reset"] = String(n.reset);
    return Response.json({ link_karma: 1, comment_karma: 2 }, { status: n.status ?? 200, headers });
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

const apiCalls = () => calls.filter((u) => u.startsWith("https://oauth.reddit.com"));

test("access tokens are cached between calls", async () => {
  await redditLiveAdapter.fetchMetrics(account);
  await redditLiveAdapter.fetchMetrics(account);
  assert.equal(calls.filter((u) => u.endsWith("/access_token")).length, 1);
  assert.equal(apiCalls().length, 2);
});

test("an exhausted budget waits for a short reset", async () => {
  next = [{ remaining: 0, reset: 1 }, { remaining: 99, reset: 600 }];
  await redditLiveAdapter.fetchMetrics(account);
  const t0 = Date.now();
  await redditLiveAdapter.fetchMetrics(account);
  assert.ok(Date.now() - t0 >= 900, "waited for the window");
  assert.equal(apiCalls().length, 2);
});

test("a long reset fails fast without calling Reddit", async () => {
  next = [{ remaining: 0, reset: 300 }];
  await redditLiveAdapter.fetchMetrics(account);
  await assert.rejects(redditLiveAdapter.fetchMetrics(account), /rate limit reached — try again in 300s/);
  assert.equal(apiCalls().length, 1);
});

test("a 429 blocks further calls until the window resets", async () => {
  next = [{ status: 429, reset: 120 }];
  await assert.rejects(redditLiveAdapter.fetchMetrics(account), /\(429\)/);
  await assert.rejects(redditLiveAdapter.fetchMetrics(account), /try again in 120s/);
  assert.equal(apiCalls().length, 1);
});
