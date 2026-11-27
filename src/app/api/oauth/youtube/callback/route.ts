// Completes the Google OAuth flow: exchanges the code for a refresh token, finds the
// user's YouTube channel, and stores it with the refresh token encrypted at rest.

import type { NextRequest } from "next/server";
import { accountsRedirect, beginCallback, callbackUri, finishCallback, upsertOAuthAccount } from "@/lib/auth/oauth-flow";
import { fetchOwnChannel, googleTokenRequest, youtubeLiveAdapter } from "@/lib/adapters/youtube";

export async function GET(req: NextRequest) {
  const begun = await beginCallback(req, "youtube");
  if (begun.response) return begun.response;
  const { context, code } = begun;

  try {
    const token = await googleTokenRequest({
      grant_type: "authorization_code",
      code,
      redirect_uri: callbackUri(req, "youtube", process.env.YOUTUBE_REDIRECT_URI),
    });
    if (!token.refresh_token) return accountsRedirect(req, "error=youtube_no_refresh_token");

    const channel = await fetchOwnChannel(token.access_token);
    if (!channel) return accountsRedirect(req, "error=youtube_no_channel");

    await upsertOAuthAccount(context, {
      network: "youtube",
      externalId: channel.id,
      handle: channel.handle,
      displayName: channel.title,
      creds: { refreshToken: token.refresh_token },
      capabilities: youtubeLiveAdapter.capabilities(),
    });
    return finishCallback(req, "youtube", "ok=youtube_connected");
  } catch {
    return accountsRedirect(req, "error=youtube_oauth_failed");
  }
}
