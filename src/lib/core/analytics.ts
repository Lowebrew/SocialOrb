// Analytics queries for a workspace over a date range. Used by the Analytics page
// and the CSV export, so both always show the same numbers.

import { prisma } from "@/lib/db/client";
import { getAdapter } from "@/lib/adapters";
import type { Network } from "@/lib/shared/types";
import { dailySeries, interactions, seriesChange, type RangeDays, type SeriesPoint } from "./analytics-format";

export interface AccountAnalytics {
  id: string;
  network: Network;
  handle: string;
  displayName: string;
  supported: boolean; // the network exposes account analytics
  followers: SeriesPoint[];
  latestFollowers: number | null;
  latestPosts: number | null;
  change: ReturnType<typeof seriesChange>;
}

export interface TopPost {
  postId: string;
  body: string;
  publishedAt: Date;
  networks: Network[];
  likes: number;
  replies: number;
  reposts: number;
  views: number | null;
  interactions: number;
  permalinks: { network: Network; url: string }[];
}

export interface WorkspaceAnalytics {
  rangeDays: RangeDays;
  since: Date;
  accounts: AccountAnalytics[];
  totals: { followers: number; followersDelta: number | null; postsPublished: number; interactions: number };
  topPosts: TopPost[];
}

export async function loadWorkspaceAnalytics(workspaceId: string, rangeDays: RangeDays, now = new Date()): Promise<WorkspaceAnalytics> {
  const since = new Date(now.getTime() - rangeDays * 24 * 60 * 60_000);

  const accounts = await prisma.socialAccount.findMany({
    where: { workspaceId, status: "connected" },
    orderBy: { createdAt: "asc" },
    include: {
      metrics: { where: { capturedAt: { gte: since } }, orderBy: { capturedAt: "asc" } },
    },
  });
  // Latest values even if nothing was captured inside the range.
  const latest = await prisma.metric.findMany({
    where: { socialAccountId: { in: accounts.map((a) => a.id) } },
    orderBy: { capturedAt: "desc" },
    distinct: ["socialAccountId", "kind"],
  });
  const latestOf = (id: string, kind: string) => latest.find((m) => m.socialAccountId === id && m.kind === kind)?.value ?? null;

  const accountRows: AccountAnalytics[] = accounts.map((a) => {
    const followers = dailySeries(a.metrics.filter((m) => m.kind === "followers"));
    return {
      id: a.id,
      network: a.network as Network,
      handle: a.handle,
      displayName: a.displayName,
      supported: getAdapter(a.network as Network).capabilities().analytics,
      followers,
      latestFollowers: latestOf(a.id, "followers"),
      latestPosts: latestOf(a.id, "posts"),
      change: seriesChange(followers),
    };
  });

  const withChange = accountRows.filter((a) => a.change);
  const totals = {
    followers: accountRows.reduce((s, a) => s + (a.latestFollowers ?? 0), 0),
    followersDelta: withChange.length ? withChange.reduce((s, a) => s + a.change!.delta, 0) : null,
    postsPublished: 0,
    interactions: 0,
  };

  // Posts that went out in the range, with per-network engagement summed per post.
  const targets = await prisma.postTarget.findMany({
    where: { status: "published", publishedAt: { gte: since }, post: { workspaceId } },
    include: { account: { select: { network: true } }, post: { select: { id: true, body: true } } },
  });
  const byPost = new Map<string, TopPost>();
  for (const t of targets) {
    const network = t.account.network as Network;
    let p = byPost.get(t.postId);
    if (!p) {
      p = { postId: t.postId, body: t.post.body, publishedAt: t.publishedAt!, networks: [], likes: 0, replies: 0, reposts: 0, views: null, interactions: 0, permalinks: [] };
      byPost.set(t.postId, p);
    }
    if (!p.networks.includes(network)) p.networks.push(network);
    if (t.publishedAt! < p.publishedAt) p.publishedAt = t.publishedAt!;
    p.likes += t.likes ?? 0;
    p.replies += t.replies ?? 0;
    p.reposts += t.reposts ?? 0;
    if (t.views != null) p.views = (p.views ?? 0) + t.views;
    p.interactions += interactions(t);
    if (t.permalink) p.permalinks.push({ network, url: t.permalink });
  }
  const posts = [...byPost.values()];
  totals.postsPublished = posts.length;
  totals.interactions = posts.reduce((s, p) => s + p.interactions, 0);

  return {
    rangeDays,
    since,
    accounts: accountRows,
    totals,
    topPosts: posts.sort((a, b) => b.interactions - a.interactions || b.publishedAt.getTime() - a.publishedAt.getTime()),
  };
}
