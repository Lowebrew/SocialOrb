// Completes the TikTok OAuth flow: exchanges the code for tokens, looks up the
// creator, and stores the account with its tokens encrypted at rest.

import type { NextRequest } from "next/server";
import { accountsRedirect, beginCallback, callbackUri, finishCallback, upsertOAuthAccount } from "@/lib/auth/oauth-flow";
import { fetchTikTokUser, tiktokLiveAdapter, tiktokTokenRequest } from "@/lib/adapters/tiktok";

export async function GET(req: NextRequest) {
  const begun = await beginCallback(req, "tiktok");
  if (begun.response) return begun.response;
  const { context, code } = begun;

  try {
    const token = await tiktokTokenRequest({
      grant_type: "authorization_code",
      code,
      redirect_uri: callbackUri(req, "tiktok", process.env.TIKTOK_REDIRECT_URI),
    });
    if (!token.refreshToken) return accountsRedirect(req, "error=tiktok_no_refresh_token");

    const user = await fetchTikTokUser(token.accessToken);
    const externalId = user.openId || token.openId;
    if (!externalId) return accountsRedirect(req, "error=tiktok_no_user");
    const handle = user.username || user.displayName || externalId;

    await upsertOAuthAccount(context, {
      network: "tiktok",
      externalId,
      handle,
      displayName: user.displayName || handle,
      creds: { accessToken: token.accessToken, refreshToken: token.refreshToken, expiresAt: token.expiresAt },
      capabilities: tiktokLiveAdapter.capabilities(),
    });
    return finishCallback(req, "tiktok", "ok=tiktok_connected");
  } catch {
    return accountsRedirect(req, "error=tiktok_oauth_failed");
  }
}
