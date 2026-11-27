// Completes the Reddit OAuth2 flow: verifies state, exchanges the code for a
// permanent refresh token, looks up the account, and stores it with the refresh
// token encrypted at rest.

import { NextResponse, type NextRequest } from "next/server";
import { prisma } from "@/lib/db/client";
import { getWorkspaceContext } from "@/lib/auth/workspace";
import { can } from "@/lib/auth/permissions";
import { oauthStateCookieName, verifyOAuthState } from "@/lib/auth/oauth-state";
import { encryptCreds } from "@/lib/crypto/tokens";
import { redditLiveAdapter, redditUserAgent } from "@/lib/adapters/reddit";

function redirectWith(req: Request, params: string) {
  return NextResponse.redirect(new URL(`/accounts?${params}`, req.url));
}

export async function GET(req: NextRequest) {
  const context = await getWorkspaceContext();
  if (!context) return NextResponse.redirect(new URL("/login", req.url));
  if (!can(context.role, "manage_accounts")) return redirectWith(req, "error=reddit_forbidden");

  const url = new URL(req.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const err = url.searchParams.get("error");
  if (err) return redirectWith(req, `error=reddit_${err}`);

  // State must match the signed cookie issued to THIS user for THIS workspace.
  const bound = await verifyOAuthState("reddit", req.cookies.get(oauthStateCookieName("reddit"))?.value, state, {
    userId: context.user.id,
    workspaceId: context.workspaceId,
  });
  if (!code || !bound) {
    return redirectWith(req, "error=reddit_state_mismatch");
  }

  const redirectUri =
    process.env.REDDIT_REDIRECT_URI || new URL("/api/oauth/reddit/callback", req.url).toString();

  try {
    const auth = "Basic " + Buffer.from(`${process.env.REDDIT_CLIENT_ID}:${process.env.REDDIT_CLIENT_SECRET}`).toString("base64");
    const tokenRes = await fetch("https://www.reddit.com/api/v1/access_token", {
      method: "POST",
      headers: {
        Authorization: auth,
        "Content-Type": "application/x-www-form-urlencoded",
        "User-Agent": redditUserAgent(),
      },
      body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: redirectUri }),
    });
    if (!tokenRes.ok) return redirectWith(req, "error=reddit_token_exchange");
    const token = (await tokenRes.json()) as { refresh_token?: string; access_token?: string };
    if (!token.refresh_token) return redirectWith(req, "error=reddit_no_refresh_token");

    const meRes = await fetch("https://oauth.reddit.com/api/v1/me", {
      headers: { Authorization: `Bearer ${token.access_token}`, "User-Agent": redditUserAgent() },
    });
    const me = (await meRes.json()) as { name?: string; id?: string };
    const handle = me.name ?? "unknown";

    const externalId = me.id ? `t2_${me.id}` : handle;
    const data = {
      displayName: `u/${handle}`,
      handle,
      encryptedCreds: encryptCreds({ refreshToken: token.refresh_token }),
      status: "connected",
      capabilitiesJson: JSON.stringify(redditLiveAdapter.capabilities()),
    };
    // Reconnecting an account this workspace already has refreshes its token
    // instead of creating a duplicate.
    const existing = await prisma.socialAccount.findFirst({
      where: { workspaceId: context.workspaceId, network: "reddit", externalId },
    });
    if (existing) {
      await prisma.socialAccount.update({ where: { id: existing.id }, data });
    } else {
      await prisma.socialAccount.create({
        data: { ...data, workspaceId: context.workspaceId, network: "reddit", externalId },
      });
    }
    await prisma.auditLog.create({
      data: {
        workspaceId: context.workspaceId, userId: context.user.id,
        action: existing ? "account.reconnect" : "account.connect",
        detail: `reddit:${handle} (oauth)`,
      },
    });

    const res = redirectWith(req, "ok=reddit_connected");
    res.cookies.delete(oauthStateCookieName("reddit"));
    return res;
  } catch {
    return redirectWith(req, "error=reddit_oauth_failed");
  }
}
