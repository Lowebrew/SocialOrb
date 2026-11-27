// Counts behind the sidebar badges for the signed-in user: open inbox conversations
// assigned to them, and (for approvers/admins) posts awaiting approval.

import { NextResponse } from "next/server";
import { prisma } from "@/lib/db/client";
import { can } from "@/lib/auth/permissions";
import { getWorkspaceContext } from "@/lib/auth/workspace";
import { countThreads } from "@/lib/core/inbox-threads";

export const dynamic = "force-dynamic";

export async function GET() {
  const context = await getWorkspaceContext();
  if (!context) return NextResponse.json({ inbox: 0, approvals: 0 }, { status: 401 });
  const [inbox, approvals] = await Promise.all([
    countThreads({ account: { workspaceId: context.workspaceId }, assignedToId: context.user.id, resolvedAt: null }),
    can(context.role, "approve")
      ? prisma.post.count({ where: { workspaceId: context.workspaceId, status: "pending_approval" } })
      : Promise.resolve(0),
  ]);
  return NextResponse.json({ inbox, approvals }, { headers: { "Cache-Control": "no-store" } });
}
