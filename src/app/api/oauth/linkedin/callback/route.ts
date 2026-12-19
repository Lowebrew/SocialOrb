// Completes the LinkedIn OAuth2 PKCE flow: verifies state, exchanges code + verifier
// for tokens, looks up the member via OpenID Connect userinfo, and stores the account
// with tokens encrypted at rest. LinkedIn members have no public username, so the
// opaque OIDC `sub` doubles as the handle and as the member id used in
// urn:li:person:{sub} when publishing.

import { NextResponse, type NextRequest } from "next/server";
import { prisma } from "@/lib/db/client";
import { getWorkspaceContext } from "@/lib/auth/workspace";
import { can } from "@/lib/auth/permissions";
import { oauthStateCookieName, verifyOAuthState } from "@/lib/auth/oauth-state";
import { encryptCreds } from "@/lib/crypto/tokens";
import { linkedinLiveAdapter, LINKEDIN_TOKEN_URL } from "@/lib/adapters/linkedin";

function redirectWith(req: Request, params: string) {
  return NextResponse.redirect(new URL(`/accounts?${params}`, req.url));
}

export async function GET(req: NextRequest) {
  const context = await getWorkspaceContext();
  if (!context) return NextResponse.redirect(new URL("/login", req.url));
  if (!can(context.role, "manage_accounts")) return redirectWith(req, "error=linkedin_forbidden");

  const url = new URL(req.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  if (url.searchParams.get("error")) return redirectWith(req, "error=linkedin_denied");

  // State must match the signed cookie issued to THIS user for THIS workspace.
  const bound = await verifyOAuthState("linkedin", req.cookies.get(oauthStateCookieName("linkedin"))?.value, state, {
    userId: context.user.id,
    workspaceId: context.workspaceId,
  });
  const verifier = req.cookies.get("linkedin_oauth_verifier")?.value;
  if (!code || !bound || !verifier) {
    return redirectWith(req, "error=linkedin_state_mismatch");
  }

  const redirectUri =
    process.env.LINKEDIN_REDIRECT_URI || new URL("/api/oauth/linkedin/callback", req.url).toString();

  try {
    // LinkedIn expects the client credentials in the form body (not Basic auth).
    const tokenRes = await fetch(LINKEDIN_TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: redirectUri,
        client_id: process.env.LINKEDIN_CLIENT_ID ?? "",
        client_secret: process.env.LINKEDIN_CLIENT_SECRET ?? "",
        code_verifier: verifier,
      }),
    });
    if (!tokenRes.ok) return redirectWith(req, "error=linkedin_token_exchange");
    const token = (await tokenRes.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
    };
    if (!token.access_token) return redirectWith(req, "error=linkedin_no_token");

    // Identify the member via OpenID Connect userinfo.
    const meRes = await fetch("https://api.linkedin.com/v2/userinfo", {
      headers: { Authorization: `Bearer ${token.access_token}` },
    });
    if (!meRes.ok) return redirectWith(req, "error=linkedin_oauth_failed");
    const me = (await meRes.json()) as { sub?: string; name?: string };
    const handle = me.sub ?? "";
    if (!handle) return redirectWith(req, "error=linkedin_oauth_failed");

    const externalId = handle; // OIDC sub == the member id in urn:li:person:{sub}
    const data = {
      displayName: me.name ?? handle,
      handle,
      encryptedCreds: encryptCreds({
        accessToken: token.access_token,
        refreshToken: token.refresh_token ?? "",
        expiresAt: String(Date.now() + (token.expires_in ?? 60 * 24 * 60 * 60) * 1000),
      }),
      status: "connected",
      capabilitiesJson: JSON.stringify(linkedinLiveAdapter.capabilities()),
    };
    // Reconnecting an account this workspace already has refreshes its tokens
    // instead of creating a duplicate.
    const existing = await prisma.socialAccount.findFirst({
      where: { workspaceId: context.workspaceId, network: "linkedin", externalId },
    });
    if (existing) {
      await prisma.socialAccount.update({ where: { id: existing.id }, data });
    } else {
      await prisma.socialAccount.create({
        data: { ...data, workspaceId: context.workspaceId, network: "linkedin", externalId },
      });
    }
    await prisma.auditLog.create({
      data: {
        workspaceId: context.workspaceId, userId: context.user.id,
        action: existing ? "account.reconnect" : "account.connect",
        detail: `linkedin:${handle} (oauth)`,
      },
    });

    const res = redirectWith(req, "ok=linkedin_connected");
    res.cookies.delete(oauthStateCookieName("linkedin"));
    res.cookies.delete("linkedin_oauth_verifier");
    return res;
  } catch {
    return redirectWith(req, "error=linkedin_oauth_failed");
  }
}