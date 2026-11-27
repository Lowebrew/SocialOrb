// Scheduler: concurrent workers never double-post, retries back off and skip
// permanent failures, background sync is claimed once per interval.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { seedWorkspace, setup } from "./helpers";

const env = setup();

let prisma: typeof import("@/lib/db/client").prisma;
let scheduler: typeof import("@/lib/core/scheduler");
before(async () => {
  ({ prisma } = await import("@/lib/db/client"));
  scheduler = await import("@/lib/core/scheduler");
});
after(async () => {
  await prisma.$disconnect();
  env.cleanup();
});

test("three workers racing publish a scheduled post exactly once; partial rollup", async () => {
  const { ws, users, accounts } = await seedWorkspace(["editor"], ["nextdoor", "twitch"]);
  const post = await prisma.post.create({
    data: {
      workspaceId: ws.id, authorId: users.editor.id, body: "race", status: "scheduled", scheduledAt: new Date(Date.now() - 60_000),
      targets: { create: accounts.map((a) => ({ socialAccountId: a.id })) },
    },
  });
  const results = await Promise.all([1, 2, 3].map(() => scheduler.runDueScheduledPosts()));
  assert.equal(results.filter((r) => r.includes(post.id)).length, 1);
  assert.equal(await prisma.auditLog.count({ where: { action: "post.publish", detail: { contains: post.id } } }), 1);
  const after = await prisma.post.findUniqueOrThrow({ where: { id: post.id }, include: { targets: true } });
  assert.equal(after.status, "partial", "twitch can't publish -> partial");
  const twitch = after.targets.find((t) => t.socialAccountId === accounts[1].id)!;
  assert.equal(twitch.nextAttemptAt, null, "permanent failure isn't auto-retried");
});

test("transient failures retry after the backoff, claimed by one worker", async () => {
  process.env.X_CLIENT_ID = "x";
  process.env.X_CLIENT_SECRET = "y";
  const realFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    if (String(input) !== "https://api.twitter.com/2/tweets") throw new Error(`unexpected fetch ${input}`);
    calls++;
    return calls === 1
      ? new Response(JSON.stringify({ title: "Service Unavailable" }), { status: 503 })
      : new Response(JSON.stringify({ data: { id: "42" } }), { status: 201 });
  }) as typeof fetch;
  try {
    const { encryptCreds } = await import("@/lib/crypto/tokens");
    const { ws, users } = await seedWorkspace(["editor"], []);
    const x = await prisma.socialAccount.create({
      data: { workspaceId: ws.id, network: "x", externalId: "x1", handle: "x_h", displayName: "x", capabilitiesJson: "{}",
        encryptedCreds: encryptCreds({ accessToken: "t", refreshToken: "r", expiresAt: String(Date.now() + 3600_000) }) },
    });
    const { publishPost } = await import("@/lib/core/publish");
    const post = await prisma.post.create({
      data: { workspaceId: ws.id, authorId: users.editor.id, body: "retry", status: "publishing", targets: { create: [{ socialAccountId: x.id }] } },
    });
    await publishPost(post.id);
    const t1 = await prisma.postTarget.findFirstOrThrow({ where: { postId: post.id } });
    assert.equal(t1.status, "failed");
    assert.ok(t1.nextAttemptAt && Math.abs(t1.nextAttemptAt.getTime() - Date.now() - 5 * 60_000) < 10_000, "retry in ~5 min");

    assert.deepEqual(await scheduler.runDueRetries(new Date()), [], "not due yet");
    const later = new Date(Date.now() + 6 * 60_000);
    const res = await Promise.all([1, 2, 3].map(() => scheduler.runDueRetries(later)));
    assert.equal(res.filter((r) => r.length).length, 1, "one worker claims the retry");
    assert.equal(calls, 2);
    assert.equal((await prisma.post.findUniqueOrThrow({ where: { id: post.id } })).status, "published");
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("background metrics sync runs once per account per interval", async () => {
  await prisma.socialAccount.updateMany({ data: { status: "disconnected" } }); // isolate from earlier tests
  const { accounts } = await seedWorkspace(["editor"], ["reddit", "facebook"]);
  const { runBackgroundSync } = await import("@/lib/core/sync");
  const ran = await Promise.all([1, 2, 3].map(() => runBackgroundSync("metrics")));
  assert.equal(ran.reduce((a, b) => a + b, 0), 2, "each account synced exactly once across workers");
  assert.equal(await prisma.metric.count({ where: { socialAccountId: { in: accounts.map((a) => a.id) } } }), 4, "no duplicate datapoints");
  assert.equal(await runBackgroundSync("metrics"), 0, "interval respected");
});
