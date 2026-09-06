// Begins the Reddit OAuth2 authorization-code flow: sets a short-lived state cookie
// and redirects the user to Reddit's consent screen.

import { NextResponse } from "next/server";
import crypto from "node:crypto";
import { getSessionUser } from "@/lib/auth/session";
import { isRedditConfigured } from "@/lib/adapters/reddit";

const SCOPES = ["identity", "submit", "read", "privatemessages", "history", "edit"].join(" ");

export async function GET(req: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.redirect(new URL("/login", req.url));
  if (!isRedditConfigured()) {
    return NextResponse.redirect(new URL("/accounts?error=reddit_not_configured", req.url));
  }

  const state = crypto.randomBytes(16).toString("hex");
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
  res.cookies.set("reddit_oauth_state", state, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 600,
  });
  return res;
}
