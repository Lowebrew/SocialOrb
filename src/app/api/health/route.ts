// Health check for load balancers / container orchestration. Reports DB
// connectivity and whether config validation found blocking errors.

import { NextResponse } from "next/server";
import { prisma } from "@/lib/db/client";
import { validateConfig } from "@/lib/config";

export const dynamic = "force-dynamic";

export async function GET() {
  const configErrors = validateConfig().filter((i) => i.level === "error").length;

  let db: "ok" | "error" = "ok";
  try {
    await prisma.$queryRaw`SELECT 1`;
  } catch {
    db = "error";
  }

  const healthy = db === "ok" && configErrors === 0;
  return NextResponse.json(
    { status: healthy ? "ok" : "degraded", db, configErrors, uptime: process.uptime() },
    { status: healthy ? 200 : 503 },
  );
}
