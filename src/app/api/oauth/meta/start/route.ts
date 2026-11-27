// Begins the Meta (Facebook Login) OAuth flow. One consent grants access to the
// user's Pages and linked Instagram Business accounts.

import { NextResponse } from "next/server";
import { getWorkspaceContext } from "@/lib/auth/workspace";
import { can } from "@/lib/auth/permissions";
import { createOAuthState, oauthCookieOptions, oauthStateCookieName } from "@/lib/auth/oauth-state";
import { isMetaConfigured, META_SCOPES } from "@/lib/adapters/meta";

export async function GET(req: Request) {
  const context = await getWorkspaceContext();
  if (!context) return NextResponse.redirect(new URL("/login", req.url));
  if (!can(context.role, "manage_accounts")) {
    return NextResponse.redirect(new URL("/accounts?error=meta_forbidden", req.url));
  }
  if (!isMetaConfigured()) {
    return NextResponse.redirect(new URL("/accounts?error=meta_not_configured", req.url));
  }

  const { state, cookie } = await createOAuthState("meta", { userId: context.user.id, workspaceId: context.workspaceId });
  const redirectUri =
    process.env.FACEBOOK_REDIRECT_URI || new URL("/api/oauth/meta/callback", req.url).toString();

  const authUrl = new URL("https://www.facebook.com/v21.0/dialog/oauth");
  authUrl.search = new URLSearchParams({
    client_id: process.env.FACEBOOK_APP_ID ?? "",
    redirect_uri: redirectUri,
    state,
    scope: META_SCOPES,
    response_type: "code",
  }).toString();

  const res = NextResponse.redirect(authUrl.toString());
  res.cookies.set(oauthStateCookieName("meta"), cookie, oauthCookieOptions());
  return res;
}
