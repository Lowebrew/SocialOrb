// Begins the TikTok Login Kit (web) OAuth flow.

import type { NextRequest } from "next/server";
import { callbackUri, startOAuth } from "@/lib/auth/oauth-flow";
import { isTikTokConfigured, TIKTOK_AUTHORIZE_URL, TIKTOK_SCOPES } from "@/lib/adapters/tiktok";

export async function GET(req: NextRequest) {
  return startOAuth(req, "tiktok", {
    configured: isTikTokConfigured(),
    authorizeUrl: (state) => {
      const url = new URL(TIKTOK_AUTHORIZE_URL);
      url.search = new URLSearchParams({
        client_key: process.env.TIKTOK_CLIENT_KEY ?? "",
        scope: TIKTOK_SCOPES,
        response_type: "code",
        redirect_uri: callbackUri(req, "tiktok", process.env.TIKTOK_REDIRECT_URI),
        state,
      }).toString();
      return url;
    },
  });
}
