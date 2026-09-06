// Begins the Meta (Facebook Login) OAuth flow. One consent grants access to the
// user's Pages and linked Instagram Business accounts.

import { NextResponse } from "next/server";
import crypto from "node:crypto";
import { getSessionUser } from "@/lib/auth/session";
import { isMetaConfigured, META_SCOPES } from "@/lib/adapters/meta";

export async function GET(req: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.redirect(new URL("/login", req.url));
  if (!isMetaConfigured()) {
    return NextResponse.redirect(new URL("/accounts?error=meta_not_configured", req.url));
  }

  const state = crypto.randomBytes(16).toString("hex");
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
  res.cookies.set("meta_oauth_state", state, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 600,
  });
  return res;
}
