// Begins the X (Twitter) OAuth 2.0 Authorization Code + PKCE flow.
// Stores the PKCE code_verifier and state in short-lived cookies for the callback.

import { NextResponse } from "next/server";
import crypto from "node:crypto";
import { getSessionUser } from "@/lib/auth/session";
import { isXConfigured, X_SCOPES } from "@/lib/adapters/x";

function base64url(buf: Buffer): string {
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export async function GET(req: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.redirect(new URL("/login", req.url));
  if (!isXConfigured()) {
    return NextResponse.redirect(new URL("/accounts?error=x_not_configured", req.url));
  }

  const state = crypto.randomBytes(16).toString("hex");
  const codeVerifier = base64url(crypto.randomBytes(32));
  const codeChallenge = base64url(crypto.createHash("sha256").update(codeVerifier).digest());
  const redirectUri =
    process.env.X_REDIRECT_URI || new URL("/api/oauth/x/callback", req.url).toString();

  const authUrl = new URL("https://twitter.com/i/oauth2/authorize");
  authUrl.search = new URLSearchParams({
    response_type: "code",
    client_id: process.env.X_CLIENT_ID ?? "",
    redirect_uri: redirectUri,
    scope: X_SCOPES,
    state,
    code_challenge: codeChallenge,
    code_challenge_method: "S256",
  }).toString();

  const res = NextResponse.redirect(authUrl.toString());
  const opts = { httpOnly: true, sameSite: "lax" as const, secure: process.env.NODE_ENV === "production", path: "/", maxAge: 600 };
  res.cookies.set("x_oauth_state", state, opts);
  res.cookies.set("x_oauth_verifier", codeVerifier, opts);
  return res;
}
