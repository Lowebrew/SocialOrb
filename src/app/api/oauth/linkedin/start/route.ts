// Begins the LinkedIn OAuth 2.0 Authorization Code + PKCE flow.
// Stores the PKCE code_verifier and state in short-lived cookies for the callback.

import { NextResponse } from "next/server";
import crypto from "node:crypto";
import { getWorkspaceContext } from "@/lib/auth/workspace";
import { can } from "@/lib/auth/permissions";
import { createOAuthState, oauthCookieOptions, oauthStateCookieName } from "@/lib/auth/oauth-state";
import { isLinkedInConfigured, LINKEDIN_SCOPES } from "@/lib/adapters/linkedin";

function base64url(buf: Buffer): string {
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export async function GET(req: Request) {
  const context = await getWorkspaceContext();
  if (!context) return NextResponse.redirect(new URL("/login", req.url));
  if (!can(context.role, "manage_accounts")) {
    return NextResponse.redirect(new URL("/accounts?error=linkedin_forbidden", req.url));
  }
  if (!isLinkedInConfigured()) {
    return NextResponse.redirect(new URL("/accounts?error=linkedin_not_configured", req.url));
  }

  const { state, cookie } = await createOAuthState("linkedin", {
    userId: context.user.id,
    workspaceId: context.workspaceId,
  });
  const codeVerifier = base64url(crypto.randomBytes(32));
  const codeChallenge = base64url(crypto.createHash("sha256").update(codeVerifier).digest());
  const redirectUri =
    process.env.LINKEDIN_REDIRECT_URI || new URL("/api/oauth/linkedin/callback", req.url).toString();

  const authUrl = new URL("https://www.linkedin.com/oauth/v2/authorization");
  authUrl.search = new URLSearchParams({
    response_type: "code",
    client_id: process.env.LINKEDIN_CLIENT_ID ?? "",
    redirect_uri: redirectUri,
    scope: LINKEDIN_SCOPES,
    state,
    code_challenge: codeChallenge,
    code_challenge_method: "S256",
  }).toString();

  const res = NextResponse.redirect(authUrl.toString());
  const opts = oauthCookieOptions();
  res.cookies.set(oauthStateCookieName("linkedin"), cookie, opts);
  res.cookies.set("linkedin_oauth_verifier", codeVerifier, opts);
  return res;
}