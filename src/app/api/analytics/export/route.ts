// CSV export of the Analytics page data for the caller's workspace.
//   ?type=accounts  — daily follower counts per account
//   ?type=posts     — per-post engagement summed across networks
//   &range=7|30|90|365

import { NextResponse, type NextRequest } from "next/server";
import { getWorkspaceContext } from "@/lib/auth/workspace";
import { loadWorkspaceAnalytics } from "@/lib/core/analytics";
import { parseRange, toCsv } from "@/lib/core/analytics-format";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const context = await getWorkspaceContext();
  if (!context) return new NextResponse("Not authenticated.", { status: 401 });

  const type = req.nextUrl.searchParams.get("type") === "posts" ? "posts" : "accounts";
  const range = parseRange(req.nextUrl.searchParams.get("range"));
  const data = await loadWorkspaceAnalytics(context.workspaceId, range);

  const rows: (string | number | null)[][] =
    type === "accounts"
      ? [
          ["network", "handle", "day_utc", "followers"],
          ...data.accounts.flatMap((a) => a.followers.map((p) => [a.network, a.handle, p.t, p.v])),
        ]
      : [
          ["post_id", "published_at_utc", "networks", "likes", "replies", "reposts", "views", "interactions", "text"],
          ...data.topPosts.map((p) => [
            p.postId,
            p.publishedAt.toISOString(),
            p.networks.join(" "),
            p.likes,
            p.replies,
            p.reposts,
            p.views,
            p.interactions,
            p.body,
          ]),
        ];

  const date = new Date().toISOString().slice(0, 10);
  return new NextResponse(toCsv(rows), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="socialtroll-${type}-${range}d-${date}.csv"`,
      "Cache-Control": "no-store",
    },
  });
}
