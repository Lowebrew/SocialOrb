// Completes the Twitch OAuth flow: exchanges the code for tokens, looks up the
// broadcaster, and stores the account with its tokens encrypted at rest.

import type { NextRequest } from "next/server";
import { accountsRedirect, beginCallback, callbackUri, finishCallback, upsertOAuthAccount } from "@/lib/auth/oauth-flow";
import { fetchTwitchUser, twitchLiveAdapter, twitchTokenRequest } from "@/lib/adapters/twitch";

export async function GET(req: NextRequest) {
  const begun = await beginCallback(req, "twitch");
  if (begun.response) return begun.response;
  const { context, code } = begun;

  try {
    const token = await twitchTokenRequest({
      grant_type: "authorization_code",
      code,
      redirect_uri: callbackUri(req, "twitch", process.env.TWITCH_REDIRECT_URI),
    });
    const user = await fetchTwitchUser(token.accessToken);
    if (!user) return accountsRedirect(req, "error=twitch_no_user");

    await upsertOAuthAccount(context, {
      network: "twitch",
      externalId: user.id,
      handle: user.login,
      displayName: user.displayName,
      creds: { accessToken: token.accessToken, refreshToken: token.refreshToken ?? "", expiresAt: token.expiresAt },
      capabilities: twitchLiveAdapter.capabilities(),
    });
    return finishCallback(req, "twitch", "ok=twitch_connected");
  } catch {
    return accountsRedirect(req, "error=twitch_oauth_failed");
  }
}
