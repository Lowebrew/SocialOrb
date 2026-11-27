// Begins the Twitch OAuth authorization-code flow.

import type { NextRequest } from "next/server";
import { callbackUri, startOAuth } from "@/lib/auth/oauth-flow";
import { isTwitchConfigured, TWITCH_AUTHORIZE_URL, TWITCH_SCOPES } from "@/lib/adapters/twitch";

export async function GET(req: NextRequest) {
  return startOAuth(req, "twitch", {
    configured: isTwitchConfigured(),
    authorizeUrl: (state) => {
      const url = new URL(TWITCH_AUTHORIZE_URL);
      url.search = new URLSearchParams({
        client_id: process.env.TWITCH_CLIENT_ID ?? "",
        redirect_uri: callbackUri(req, "twitch", process.env.TWITCH_REDIRECT_URI),
        response_type: "code",
        scope: TWITCH_SCOPES,
        force_verify: "true",
        state,
      }).toString();
      return url;
    },
  });
}
