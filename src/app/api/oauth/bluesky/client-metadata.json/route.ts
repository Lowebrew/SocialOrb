// OAuth client metadata that Bluesky's authorization servers fetch (the URL is our
// client_id). Public by design; 404 when Bluesky OAuth isn't enabled.

import { NextResponse } from "next/server";
import { blueskyClientMetadata, isBlueskyOAuthEnabled, publicBase } from "@/lib/adapters/bluesky-oauth";

export const dynamic = "force-dynamic";

export function GET() {
  const base = publicBase();
  if (!isBlueskyOAuthEnabled() || !base) return new NextResponse("Not found", { status: 404 });
  return NextResponse.json(blueskyClientMetadata(base), { headers: { "Cache-Control": "public, max-age=300" } });
}
