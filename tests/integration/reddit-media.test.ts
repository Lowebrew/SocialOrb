// Reddit image posts: each image gets an upload lease (/api/media/asset.json) and is
// POSTed to S3 (lease fields first, file last). Two or more images -> a gallery
// (JSON, media ids); one image -> kind=image with the S3 URL, confirmed over a
// websocket, falling back to the account's newest submissions, and otherwise a
// permanent "check before retrying" failure so it can't be posted twice.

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

type Call = { url: string; body: unknown };
type WsBehaviour = { type: "message"; data: unknown } | { type: "error" };

test("Reddit galleries, image posts with websocket confirmation and fallbacks, text unchanged", async () => {
  const sharp = (await import("sharp")).default;
  const posts = await import("@/app/actions/posts");
  const { encryptCreds } = await import("@/lib/crypto/tokens");
  const { users, ws } = await seedWorkspace(["editor"], []);
  const reddit = await prisma.socialAccount.create({
    data: {
      workspaceId: ws.id, network: "reddit", externalId: "t2_me", handle: "brandbot", displayName: "brandbot", capabilitiesJson: "{}",
      encryptedCreds: encryptCreds({ refreshToken: "refresh" }),
    },
  });

  const S3 = "https://reddit-uploaded-media.s3-accelerate.amazonaws.com";
  const calls: Call[] = [];
  let lease = 0;
  let submitted: { subreddit: string; title: string; permalink: string; created_utc: number }[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input);
    const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200, headers: { "content-type": "application/json" } });
    if (url === "https://www.reddit.com/api/v1/access_token") return json({ access_token: "access" });
    if (url === "https://oauth.reddit.com/api/media/asset.json") {
      calls.push({ url, body: Object.fromEntries(init.body as URLSearchParams) });
      lease++;
      return json({
        args: {
          action: "//reddit-uploaded-media.s3-accelerate.amazonaws.com",
          fields: [{ name: "acl", value: "public-read" }, { name: "key", value: `rte_images/k${lease}` }, { name: "policy", value: "p" }],
        },
        asset: { asset_id: `asset${lease}`, websocket_url: "wss://ignored" },
      });
    }
    if (url === S3) {
      const fd = init.body as FormData;
      const keys = [...fd.keys()];
      const file = fd.get("file") as Blob;
      calls.push({ url, body: { keys, type: file.type, size: file.size } });
      return new Response("", { status: 201 });
    }
    if (url === "https://oauth.reddit.com/api/submit_gallery_post.json") {
      calls.push({ url, body: JSON.parse(String(init.body)) });
      return json({ json: { errors: [], data: { id: "t3_gal1", url: "https://www.reddit.com/r/pics/comments/gal1/two_pics/" } } });
    }
    if (url === "https://oauth.reddit.com/api/submit") {
      const body = Object.fromEntries(init.body as URLSearchParams);
      calls.push({ url, body });
      return body.kind === "self"
        ? json({ json: { errors: [], data: { name: "t3_self1", url: "https://www.reddit.com/r/pics/comments/self1/t/" } } })
        : json({ json: { errors: [], data: { user_submitted_page: "https://www.reddit.com/user/brandbot/submitted/", websocket_url: "wss://ws.reddit.test/x" } } });
    }
    if (url === "https://oauth.reddit.com/api/v1/me") return json({ name: "brandbot" });
    if (url.startsWith("https://oauth.reddit.com/user/brandbot/submitted")) {
      return json({ data: { children: submitted.map((d) => ({ kind: "t3", data: d })) } });
    }
    throw new Error(`unexpected fetch ${url}`);
  }) as typeof fetch;

  // A websocket that delivers one scripted event per connection.
  let wsBehaviour: WsBehaviour = { type: "error" };
  const realWs = globalThis.WebSocket;
  class FakeWebSocket {
    onmessage: ((ev: { data: string }) => void) | null = null;
    onerror: (() => void) | null = null;
    constructor(public url: string) {
      const b = wsBehaviour;
      setTimeout(() => (b.type === "message" ? this.onmessage?.({ data: JSON.stringify(b.data) }) : this.onerror?.()), 5);
    }
    close() {}
  }
  (globalThis as { WebSocket: unknown }).WebSocket = FakeWebSocket;

  const png = async (c: string) =>
    new File([new Uint8Array(await sharp({ create: { width: 400, height: 300, channels: 3, background: c } }).png().toBuffer())], `${c}.png`, { type: "image/png" });
  const post = async (body: string, title: string, colors: string[]) => {
    const f = form({ body, mode: "publish", accountIds: reddit.id, redditSubreddit: "r/pics", redditTitle: title });
    for (const c of colors) f.append("images", await png(c));
    await posts.createPostAction({}, f);
    return prisma.postTarget.findFirstOrThrow({ where: { post: { body } } });
  };

  try {
    await loginAs(users.editor.id);

    // Two images -> one gallery post
    let t = await post("gallery text", "Two pics", ["red", "blue"]);
    assert.equal(t.status, "published", t.error ?? "");
    assert.equal(t.externalPostId, "t3_gal1");
    const leases = calls.filter((c) => c.url.endsWith("/api/media/asset.json"));
    assert.equal(leases.length, 2);
    assert.match((leases[0].body as { filepath: string }).filepath, /^[a-f0-9]{32}\.jpg$/);
    assert.equal((leases[0].body as { mimetype: string }).mimetype, "image/jpeg");
    for (const u of calls.filter((c) => c.url === S3)) {
      assert.deepEqual((u.body as { keys: string[] }).keys, ["acl", "key", "policy", "file"], "lease fields first, file last");
      assert.equal((u.body as { type: string }).type, "image/jpeg");
    }
    const gallery = calls.find((c) => c.url.endsWith("submit_gallery_post.json"))!.body as Record<string, unknown>;
    assert.equal(gallery.sr, "pics");
    assert.equal(gallery.title, "Two pics");
    assert.equal(gallery.text, "gallery text");
    assert.deepEqual(gallery.items, [
      { media_id: "asset1", caption: "", outbound_url: "" },
      { media_id: "asset2", caption: "", outbound_url: "" },
    ]);

    // One image -> kind=image with the S3 URL, confirmed over the websocket
    calls.length = 0;
    wsBehaviour = { type: "message", data: { type: "success", payload: { redirect: "https://www.reddit.com/r/pics/comments/img42/one_pic/" } } };
    t = await post("single text", "One pic", ["green"]);
    assert.equal(t.status, "published", t.error ?? "");
    assert.equal(t.externalPostId, "t3_img42");
    const submit = calls.find((c) => c.url.endsWith("/api/submit"))!.body as Record<string, string>;
    assert.equal(submit.kind, "image");
    assert.equal(submit.url, `${S3}/rte_images/k3`);
    assert.equal(submit.text, "single text");

    // Websocket drops -> found among the newest submissions
    wsBehaviour = { type: "error" };
    submitted = [{ subreddit: "pics", title: "Fallback pic", permalink: "/r/pics/comments/fb7/fallback_pic/", created_utc: Date.now() / 1000 }];
    t = await post("fallback text", "Fallback pic", ["white"]);
    assert.equal(t.status, "published", t.error ?? "");
    assert.equal(t.externalPostId, "t3_fb7");

    // Websocket drops and it isn't found -> permanent failure, not retried (could duplicate)
    submitted = [];
    t = await post("unconfirmed text", "Lost pic", ["black"]);
    assert.equal(t.status, "failed");
    assert.match(t.error ?? "", /check r\/pics before retrying/);
    assert.equal(t.nextAttemptAt, null);

    // Reddit says processing failed -> permanent failure
    wsBehaviour = { type: "message", data: { type: "failed", payload: {} } };
    t = await post("rejected text", "Bad pic", ["yellow"]);
    assert.equal(t.status, "failed");
    assert.match(t.error ?? "", /couldn't process the image/);
    assert.equal(t.nextAttemptAt, null);

    // Text-only posts are unchanged
    calls.length = 0;
    t = await post("just text", "Text", []);
    assert.equal(t.status, "published");
    assert.equal(t.externalPostId, "t3_self1");
    assert.deepEqual(calls.map((c) => c.url), ["https://oauth.reddit.com/api/submit"]);
    assert.equal((calls[0].body as Record<string, string>).kind, "self");
  } finally {
    globalThis.fetch = realFetch;
    (globalThis as { WebSocket: unknown }).WebSocket = realWs;
  }
});
