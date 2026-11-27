// Begins the Reddit OAuth2 authorization-code flow: sets a short-lived state cookie
// and redirects the user to Reddit's consent screen.

import { NextResponse } from "next/server";
import { getWorkspaceContext } from "@/lib/auth/workspace";
import { can } from "@/lib/auth/permissions";
import { createOAuthState, oauthCookieOptions, oauthStateCookieName } from "@/lib/auth/oauth-state";
import { isRedditConfigured } from "@/lib/adapters/reddit";

const SCOPES = ["identity", "submit", "read", "privatemessages", "history", "edit"].join(" ");

export async function GET(req: Request) {
  const context = await getWorkspaceContext();
  if (!context) return NextResponse.redirect(new URL("/login", req.url));
  if (!can(context.role, "manage_accounts")) {
    return NextResponse.redirect(new URL("/accounts?error=reddit_forbidden", req.url));
  }
  if (!isRedditConfigured()) {
    return NextResponse.redirect(new URL("/accounts?error=reddit_not_configured", req.url));
  }

  const { state, cookie } = await createOAuthState("reddit", { userId: context.user.id, workspaceId: context.workspaceId });
  const redirectUri =
    process.env.REDDIT_REDIRECT_URI || new URL("/api/oauth/reddit/callback", req.url).toString();

  const authUrl = new URL("https://www.reddit.com/api/v1/authorize");
  authUrl.search = new URLSearchParams({
    client_id: process.env.REDDIT_CLIENT_ID ?? "",
    response_type: "code",
    state,
    redirect_uri: redirectUri,
    duration: "permanent",
    scope: SCOPES,
  }).toString();

  const res = NextResponse.redirect(authUrl.toString());
  res.cookies.set(oauthStateCookieName("reddit"), cookie, oauthCookieOptions());
  return res;
}
