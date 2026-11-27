// Analytics: metrics sync fills post engagement, history/range/ranking, CSV export.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { loginAs, seedWorkspace, setup } from "./helpers";

const env = setup();

let prisma: typeof import("@/lib/db/client").prisma;
before(async () => {
  ({ prisma } = await import("@/lib/db/client"));
});
after(async () => {
  await prisma.$disconnect();
  env.cleanup();
});

const DAY = 24 * 3600_000;

test("history, engagement, ranking and CSV export", async () => {
  const { collectMetricsForAccount } = await import("@/lib/core/sync");
  const { loadWorkspaceAnalytics } = await import("@/lib/core/analytics");
  const { GET } = await import("@/app/api/analytics/export/route");
  const { NextRequest } = await import("next/server");

  const { ws, users, accounts } = await seedWorkspace(["admin"], ["reddit"]);
  const acct = await prisma.socialAccount.update({ where: { id: accounts[0].id }, data: { handle: "=cmd|evil" } });

  // 10 days of follower history, 4 samples a day
  const start = Date.now() - 9 * DAY;
  const rows = [];
  for (let d = 0; d < 10; d++) for (let s = 0; s < 4; s++) {
    rows.push({ socialAccountId: acct.id, kind: "followers", value: 100 + d * 5 + s, capturedAt: new Date(start + d * DAY + s * 6 * 3600_000 - 20 * 3600_000) });
  }
  await prisma.metric.createMany({ data: rows });

  const mkPost = (body: string, daysAgo: number) =>
    prisma.post.create({
      data: {
        workspaceId: ws.id, authorId: users.admin.id, body, status: "published",
        targets: { create: [{ socialAccountId: acct.id, status: "published", externalPostId: `t3_${body.replace(/\W/g, "")}`, publishedAt: new Date(Date.now() - daysAgo * DAY) }] },
      },
    });
  await mkPost("alpha", 1);
  await mkPost('beta, "quoted"', 3);
  await mkPost("old", 12);

  await collectMetricsForAccount(acct);
  const targets = await prisma.postTarget.findMany({ where: { socialAccountId: acct.id } });
  assert.ok(targets.every((t) => t.metricsAt && (t.likes ?? -1) >= 0 && (t.replies ?? -1) >= 0), "engagement filled, non-negative");

  const a30 = await loadWorkspaceAnalytics(ws.id, 30);
  assert.ok(a30.accounts[0].followers.length >= 10, "one point per day");
  assert.equal(a30.totals.postsPublished, 3);
  const ranks = a30.topPosts.map((p) => p.interactions);
  assert.deepEqual(ranks, [...ranks].sort((a, b) => b - a), "ranked by interactions");
  assert.equal((await loadWorkspaceAnalytics(ws.id, 7)).totals.postsPublished, 2, "range excludes older posts");

  await loginAs(users.admin.id);
  const res = await GET(new NextRequest("http://localhost/api/analytics/export?type=posts&range=30"));
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-disposition") ?? "", /socialtroll-posts-30d/);
  assert.match(await res.text(), /"beta, ""quoted"""/);
  const accountsCsv = await (await GET(new NextRequest("http://localhost/api/analytics/export?type=accounts&range=7"))).text();
  assert.match(accountsCsv, /^network,handle,day_utc,followers\r\nreddit,'=cmd\|evil,/, "formula-like cells neutralised");

  await loginAs(null);
  assert.equal((await GET(new NextRequest("http://localhost/api/analytics/export"))).status, 401);
});
