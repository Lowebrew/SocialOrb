// Public half of BLUESKY_OAUTH_PRIVATE_KEY, used by Bluesky to verify our signed
// token requests (private_key_jwt). Public by design.

import { NextResponse } from "next/server";
import { blueskyPublicJwks, isBlueskyOAuthEnabled } from "@/lib/adapters/bluesky-oauth";

export const dynamic = "force-dynamic";

export async function GET() {
  if (!isBlueskyOAuthEnabled()) return new NextResponse("Not found", { status: 404 });
  return NextResponse.json(await blueskyPublicJwks(), { headers: { "Cache-Control": "public, max-age=300" } });
}
