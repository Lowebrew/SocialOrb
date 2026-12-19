import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { linkedinLiveAdapter, isLinkedInConfigured, LINKEDIN_TOKEN_URL } from "./linkedin";
import type { Draft } from "@/lib/shared/types";
import type { AdapterAccount } from "./types";

// LinkedIn is a write-only integration for members: publishing goes through the
// Posts API, everything that reads back stays disabled. Against a mocked fetch.
const account: AdapterAccount = {
  id: "a1",
  network: "linkedin",
  handle: "sub-123",
  displayName: "Test Member",
  externalId: "sub-123",
  creds: { accessToken: "tok", refreshToken: "r1", expiresAt: String(Date.now() + 3_600_000) },
};
const draft = (body: string, media: Draft["media"] = []): Draft => ({ body, media });
const POSTS_URL = "https://api.linkedin.com/rest/posts";
const postOk = (id = "urn:li:share:abc123") => ({
  match: (u: string) => u === POSTS_URL,
  body: {},
  status: 201,
  headers: { "x-restli-id": id },
});

const realFetch = globalThis.fetch;
const realUploadDir = process.env.UPLOAD_DIR;
let tmpDir: string | undefined;
let calls: { url: string; init?: RequestInit }[] = [];
let responses: {
  match: (url: string) => boolean;
  body?: unknown;
  status?: number;
  headers?: Record<string, string>;
}[] = [];

beforeEach(() => {
  process.env.LINKEDIN_CLIENT_ID = "id";
  process.env.LINKEDIN_CLIENT_SECRET = "secret";
  calls = [];
  responses = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    const r = responses.find((x) => x.match(url));
    if (!r) throw new Error(`unexpected fetch: ${url}`);
    const headers: Record<string, string> = { "Content-Type": "application/json", ...(r.headers ?? {}) };
    return new Response(r.body === undefined ? "{}" : JSON.stringify(r.body), {
      status: r.status ?? 200,
      headers,
    });
  }) as typeof fetch;
});
afterEach(async () => {
  globalThis.fetch = realFetch;
  if (realUploadDir === undefined) delete process.env.UPLOAD_DIR;
  else process.env.UPLOAD_DIR = realUploadDir;
  delete process.env.LINKEDIN_CLIENT_ID;
  delete process.env.LINKEDIN_CLIENT_SECRET;
  if (tmpDir) {
    await rm(tmpDir, { recursive: true, force: true });
    tmpDir = undefined;
  }
});

test("capabilities advertise a write-only integration", () => {
  const cap = linkedinLiveAdapter.capabilities();
  assert.equal(cap.publish, true);
  assert.equal(cap.schedule, true);
  assert.deepEqual(cap.inbox, { comments: false, mentions: false, dms: false });
  assert.equal(cap.analytics, false);
  assert.deepEqual(cap.limits, { maxChars: 3000, maxMedia: 1 });
});

test("publish posts text as the member with Restli headers", async () => {
  responses = [postOk()];
  const result = await linkedinLiveAdapter.publish(account, draft("Hello LinkedIn"));
  assert.equal(calls.length, 1);
  const call = calls[0];
  assert.equal(call.url, POSTS_URL);
  const headers = call.init?.headers as Record<string, string>;
  assert.equal(headers.Authorization, "Bearer tok");
  assert.equal(headers["LinkedIn-Version"], "202611");
  assert.equal(headers["X-Restli-Protocol-Version"], "2.0.0");
  const body = JSON.parse(String(call.init?.body));
  assert.equal(body.author, "urn:li:person:sub-123");
  assert.equal(body.commentary, "Hello LinkedIn");
  assert.equal(body.lifecycleState, "PUBLISHED");
  assert.equal(body.visibility, "PUBLIC");
  assert.equal(body.distribution.feedDistribution, "MAIN_FEED");
  assert.equal(body.content, undefined);
  assert.equal(result.externalPostId, "urn:li:share:abc123");
  assert.equal(result.permalink, "https://www.linkedin.com/feed/update/urn:li:share:abc123");
});

test("a valid access token is reused without refreshing", async () => {
  responses = [postOk(), postOk("urn:li:share:def")];
  await linkedinLiveAdapter.publish(account, draft("one"));
  await linkedinLiveAdapter.publish(account, draft("two"));
  assert.equal(calls.filter((c) => c.url === LINKEDIN_TOKEN_URL).length, 0);
  assert.equal(calls.filter((c) => c.url === POSTS_URL).length, 2);
});

test("image-only posts are rejected before any call", async () => {
  await assert.rejects(
    linkedinLiveAdapter.publish(account, draft("   ", [{ assetId: "x", mime: "image/jpeg", width: 1, height: 1 }])),
    /need text/,
  );
  assert.equal(calls.length, 0);
});

test("an account without a member id is rejected", async () => {
  await assert.rejects(linkedinLiveAdapter.publish({ ...account, externalId: undefined }, draft("hi")), /no member id/);
  assert.equal(calls.length, 0);
});

test("a 403 is a permanent failure pointing at reconnect", async () => {
  responses = [{ match: (u) => u === POSTS_URL, body: { message: "forbidden" }, status: 403 }];
  await assert.rejects(linkedinLiveAdapter.publish(account, draft("hi")), /Reconnect LinkedIn/);
});

test("a 500 surfaces as a retryable error", async () => {
  responses = [{ match: (u) => u === POSTS_URL, body: { message: "boom" }, status: 500 }];
  await assert.rejects(linkedinLiveAdapter.publish(account, draft("hi")), /publish failed \(500\): boom/);
});

test("an image post uploads the bytes and references the returned URN", async () => {
  // A tiny real JPEG so sharp can decode and re-encode it.
  tmpDir = await mkdtemp(path.join(os.tmpdir(), "linkedin-media-"));
  process.env.UPLOAD_DIR = tmpDir;
  const assetId = "ab".repeat(16); // 32 hex chars, the media store's id shape
  const jpeg = await sharp({ create: { width: 4, height: 4, channels: 3, background: "#3366cc" } })
    .jpeg()
    .toBuffer();
  await writeFile(path.join(tmpDir, `${assetId}.jpg`), jpeg);

  responses = [
    {
      match: (u) => u.includes("/rest/images"),
      body: { value: { uploadUrl: "https://uploads.example/put", uploadedImages: ["urn:li:image:test1"] } },
    },
    { match: (u) => u === "https://uploads.example/put" },
    postOk("urn:li:share:img1"),
  ];
  const result = await linkedinLiveAdapter.publish(
    account,
    draft("A blue square", [{ assetId, mime: "image/jpeg", width: 4, height: 4, alt: "A blue square" }]),
  );

  const init = calls[0];
  assert.ok(init.url.includes("/rest/images?action=initializeUpload"));
  assert.deepEqual(JSON.parse(String(init.init?.body)), {
    initializeUploadRequest: { owner: "urn:li:person:sub-123" },
  });
  const put = calls.find((c) => c.url === "https://uploads.example/put");
  assert.ok(put, "PUT to the upload URL happened");
  assert.equal((put.init?.headers as Record<string, string>)["Content-Type"], "image/jpeg");
  const postBody = JSON.parse(String(calls.find((c) => c.url === POSTS_URL)?.init?.body));
  assert.deepEqual(postBody.content, { media: { id: "urn:li:image:test1", altText: "A blue square" } });
  assert.equal(result.permalink, "https://www.linkedin.com/feed/update/urn:li:share:img1");
});

test("the credential form and the read paths are refused", async () => {
  await assert.rejects(linkedinLiveAdapter.connect({} as never), /OAuth flow/);
  assert.deepEqual(await linkedinLiveAdapter.fetchInbox(account), []);
  assert.deepEqual(await linkedinLiveAdapter.fetchMetrics(account), []);
  await assert.rejects(linkedinLiveAdapter.reply(account, "m1", "hi"), /Community Management/);
});

test("the configured flag follows the env", () => {
  assert.equal(isLinkedInConfigured(), true);
  process.env.LINKEDIN_CLIENT_SECRET = "";
  assert.equal(isLinkedInConfigured(), false);
});