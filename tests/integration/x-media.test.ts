// X image posts: each image is uploaded (multipart, tweet_image, <= 5 MB), its alt
// text set via /2/media/metadata, and the post created with media.media_ids.
// A 403 on upload (token without media.write) is a permanent "reconnect X" error.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { form, loginAs, seedWorkspace, setup } from "./helpers";

const env = setup();

let prisma: typeof import("@/lib/db/client").prisma;
before(async () => {
  ({ prisma } = await import("@/lib/db/client"));
  process.env.X_CLIENT_ID = "x-id";
  process.env.X_CLIENT_SECRET = "x-secret";
});
after(async () => {
  await prisma.$disconnect();
  env.cleanup();
});

type Call = { url: string; body: unknown; fields?: Record<string, string | number> };

test("images upload with alt text and attach to the post; 403 asks to reconnect", async () => {
  const sharp = (await import("sharp")).default;
  const posts = await import("@/app/actions/posts");
  const { encryptCreds } = await import("@/lib/crypto/tokens");
  const { users, ws } = await seedWorkspace(["editor"], []);
  const x = await prisma.socialAccount.create({
    data: {
      workspaceId: ws.id, network: "x", externalId: "x-1", handle: "brand", displayName: "Brand", capabilitiesJson: "{}",
      encryptedCreds: encryptCreds({ accessToken: "tok", refreshToken: "r", expiresAt: String(Date.now() + 3600_000) }),
    },
  });

  const calls: Call[] = [];
  let uploadStatus = 200;
  let n = 0;
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input);
    if (url === "https://api.x.com/2/media/upload") {
      const fd = init.body as FormData;
      const media = fd.get("media") as Blob;
      calls.push({ url, body: null, fields: { media_category: String(fd.get("media_category")), size: media.size, type: media.type } });
      if (uploadStatus !== 200) return new Response(JSON.stringify({ title: "Forbidden" }), { status: uploadStatus });
      return new Response(JSON.stringify({ data: { id: `17000000000000000${++n}` } }), { status: 200 });
    }
    if (url === "https://api.x.com/2/media/metadata" || url === "https://api.twitter.com/2/tweets") {
      calls.push({ url, body: JSON.parse(String(init.body)) });
      return url.endsWith("/tweets")
        ? new Response(JSON.stringify({ data: { id: "1999" } }), { status: 201 })
        : new Response(JSON.stringify({ data: { id: "x" } }), { status: 200 });
    }
    throw new Error(`unexpected fetch ${url}`);
  }) as typeof fetch;

  try {
    const png = async (c: string) =>
      new File([new Uint8Array(await sharp({ create: { width: 800, height: 600, channels: 3, background: c } }).png().toBuffer())], `${c}.png`, { type: "image/png" });
    await loginAs(users.editor.id);
    const f = form({ body: "two pics", mode: "publish", accountIds: x.id });
    f.append("images", await png("red")); f.append("imageAlt", "A red card");
    f.append("images", await png("blue")); f.append("imageAlt", "");
    const r = await posts.createPostAction({}, f);
    assert.match(r.ok ?? "", /Published to 1 account/);

    const uploads = calls.filter((c) => c.url.endsWith("/media/upload"));
    assert.equal(uploads.length, 2);
    assert.ok(uploads.every((u) => u.fields!.media_category === "tweet_image" && u.fields!.type === "image/jpeg" && Number(u.fields!.size) <= 5 * 1024 * 1024));
    const meta = calls.filter((c) => c.url.endsWith("/media/metadata"));
    assert.deepEqual(meta.map((m) => m.body), [{ id: "170000000000000001", metadata: { alt_text: { text: "A red card" } } }], "alt text only where given");
    const tweet = calls.find((c) => c.url.endsWith("/tweets"))!.body as { text: string; media?: { media_ids: string[] } };
    assert.deepEqual(tweet, { text: "two pics", media: { media_ids: ["170000000000000001", "170000000000000002"] } });

    // More than 4 images is rejected for X before anything is uploaded
    const many = form({ body: "five", mode: "publish", accountIds: x.id });
    for (const c of ["red", "green", "blue", "white", "black"]) many.append("images", await png(c));
    assert.match((await posts.createPostAction({}, many)).error ?? "", /at most 4 image/);

    // Token without media.write -> clear, permanent reconnect error (no auto-retry)
    uploadStatus = 403;
    const g = form({ body: "pic", mode: "publish", accountIds: x.id });
    g.append("images", await png("green"));
    await posts.createPostAction({}, g);
    const failed = await prisma.postTarget.findFirstOrThrow({ where: { post: { body: "pic" } } });
    assert.equal(failed.status, "failed");
    assert.match(failed.error ?? "", /Reconnect X/);
    assert.equal(failed.nextAttemptAt, null, "permanent: not auto-retried");

    // Text-only posts are unchanged (no upload calls)
    calls.length = 0;
    await posts.createPostAction({}, form({ body: "just text", mode: "publish", accountIds: x.id }));
    assert.deepEqual(calls.map((c) => c.url), ["https://api.twitter.com/2/tweets"]);
    assert.deepEqual(calls[0].body, { text: "just text" });
  } finally {
    globalThis.fetch = realFetch;
  }
});
