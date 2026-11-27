// Begins the Google OAuth flow for YouTube (offline access, so a refresh token is issued).

import type { NextRequest } from "next/server";
import { callbackUri, startOAuth } from "@/lib/auth/oauth-flow";
import { GOOGLE_AUTHORIZE_URL, isYouTubeConfigured, YOUTUBE_SCOPES } from "@/lib/adapters/youtube";

export async function GET(req: NextRequest) {
  return startOAuth(req, "youtube", {
    configured: isYouTubeConfigured(),
    authorizeUrl: (state) => {
      const url = new URL(GOOGLE_AUTHORIZE_URL);
      url.search = new URLSearchParams({
        client_id: process.env.YOUTUBE_CLIENT_ID ?? "",
        redirect_uri: callbackUri(req, "youtube", process.env.YOUTUBE_REDIRECT_URI),
        response_type: "code",
        scope: YOUTUBE_SCOPES,
        access_type: "offline",
        prompt: "consent", // always return a refresh token, even on reconnect
        include_granted_scopes: "true",
        state,
      }).toString();
      return url;
    },
  });
}
