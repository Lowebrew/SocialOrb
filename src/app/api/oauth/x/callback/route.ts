// Completes the X OAuth2 PKCE flow: verifies state, exchanges code + verifier for
// tokens, looks up the user, and stores the account with tokens encrypted at rest.

import { NextResponse, type NextRequest } from "next/server";
import { prisma } from "@/lib/db/client";
import { getWorkspaceContext } from "@/lib/auth/workspace";
import { can } from "@/lib/auth/permissions";
import { oauthStateCookieName, verifyOAuthState } from "@/lib/auth/oauth-state";
import { encryptCreds } from "@/lib/crypto/tokens";
import { xLiveAdapter, X_TOKEN_URL } from "@/lib/adapters/x";

function redirectWith(req: Request, params: string) {
  return NextResponse.redirect(new URL(`/accounts?${params}`, req.url));
}

export async function GET(req: NextRequest) {
  const context = await getWorkspaceContext();
  if (!context) return NextResponse.redirect(new URL("/login", req.url));
  if (!can(context.role, "manage_accounts")) return redirectWith(req, "error=x_forbidden");

  const url = new URL(req.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  if (url.searchParams.get("error")) return redirectWith(req, "error=x_denied");

  // State must match the signed cookie issued to THIS user for THIS workspace.
  const bound = await verifyOAuthState("x", req.cookies.get(oauthStateCookieName("x"))?.value, state, {
    userId: context.user.id,
    workspaceId: context.workspaceId,
  });
  const verifier = req.cookies.get("x_oauth_verifier")?.value;
  if (!code || !bound || !verifier) {
    return redirectWith(req, "error=x_state_mismatch");
  }

  const redirectUri =
    process.env.X_REDIRECT_URI || new URL("/api/oauth/x/callback", req.url).toString();

  try {
    const auth = "Basic " + Buffer.from(`${process.env.X_CLIENT_ID}:${process.env.X_CLIENT_SECRET}`).toString("base64");
    const tokenRes = await fetch(X_TOKEN_URL, {
      method: "POST",
      headers: { Authorization: auth, "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: redirectUri,
        code_verifier: verifier,
        client_id: process.env.X_CLIENT_ID ?? "",
      }),
    });
    if (!tokenRes.ok) return redirectWith(req, "error=x_token_exchange");
    const token = (await tokenRes.json()) as { access_token?: string; refresh_token?: string; expires_in?: number };
    if (!token.access_token) return redirectWith(req, "error=x_no_token");

    // Identify the account.
    const meRes = await fetch("https://api.twitter.com/2/users/me", {
      headers: { Authorization: `Bearer ${token.access_token}` },
    });
    const me = (await meRes.json()) as { data?: { id?: string; username?: string; name?: string } };
    const handle = me.data?.username ?? "unknown";

    const externalId = me.data?.id ?? handle;
    const data = {
      displayName: me.data?.name ?? handle,
      handle,
      encryptedCreds: encryptCreds({
        accessToken: token.access_token,
        refreshToken: token.refresh_token ?? "",
        expiresAt: String(Date.now() + (token.expires_in ?? 7200) * 1000),
      }),
      status: "connected",
      capabilitiesJson: JSON.stringify(xLiveAdapter.capabilities()),
    };
    // Reconnecting an account this workspace already has refreshes its tokens
    // instead of creating a duplicate.
    const existing = await prisma.socialAccount.findFirst({
      where: { workspaceId: context.workspaceId, network: "x", externalId },
    });
    if (existing) {
      await prisma.socialAccount.update({ where: { id: existing.id }, data });
    } else {
      await prisma.socialAccount.create({
        data: { ...data, workspaceId: context.workspaceId, network: "x", externalId },
      });
    }
    await prisma.auditLog.create({
      data: {
        workspaceId: context.workspaceId, userId: context.user.id,
        action: existing ? "account.reconnect" : "account.connect",
        detail: `x:${handle} (oauth)`,
      },
    });

    const res = redirectWith(req, "ok=x_connected");
    res.cookies.delete(oauthStateCookieName("x"));
    res.cookies.delete("x_oauth_verifier");
    return res;
  } catch {
    return redirectWith(req, "error=x_oauth_failed");
  }
}
