// Completes the Meta OAuth flow: verifies state, exchanges the code for a
// long-lived user token, discovers Pages + linked Instagram accounts, and stores
// one SocialAccount per Page / IG account with its page token encrypted at rest.

import { NextResponse, type NextRequest } from "next/server";
import { prisma } from "@/lib/db/client";
import { getWorkspaceContext } from "@/lib/auth/workspace";
import { can } from "@/lib/auth/permissions";
import { oauthStateCookieName, verifyOAuthState } from "@/lib/auth/oauth-state";
import { encryptCreds } from "@/lib/crypto/tokens";
import { GRAPH } from "@/lib/adapters/meta";
import {
  discoverMetaAccounts,
  exchangeLongLivedUserToken,
  facebookLiveAdapter,
  instagramLiveAdapter,
} from "@/lib/adapters/meta";

function redirectWith(req: Request, params: string) {
  return NextResponse.redirect(new URL(`/accounts?${params}`, req.url));
}

export async function GET(req: NextRequest) {
  const context = await getWorkspaceContext();
  if (!context) return NextResponse.redirect(new URL("/login", req.url));
  if (!can(context.role, "manage_accounts")) return redirectWith(req, "error=meta_forbidden");

  const url = new URL(req.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  if (url.searchParams.get("error")) return redirectWith(req, "error=meta_denied");

  // State must match the signed cookie issued to THIS user for THIS workspace.
  const bound = await verifyOAuthState("meta", req.cookies.get(oauthStateCookieName("meta"))?.value, state, {
    userId: context.user.id,
    workspaceId: context.workspaceId,
  });
  if (!code || !bound) {
    return redirectWith(req, "error=meta_state_mismatch");
  }

  const redirectUri =
    process.env.FACEBOOK_REDIRECT_URI || new URL("/api/oauth/meta/callback", req.url).toString();

  try {
    // 1. Code -> short-lived user token.
    const tokenUrl = new URL(`${GRAPH}/oauth/access_token`);
    tokenUrl.searchParams.set("client_id", process.env.FACEBOOK_APP_ID ?? "");
    tokenUrl.searchParams.set("client_secret", process.env.FACEBOOK_APP_SECRET ?? "");
    tokenUrl.searchParams.set("redirect_uri", redirectUri);
    tokenUrl.searchParams.set("code", code);
    const tokenRes = await fetch(tokenUrl);
    if (!tokenRes.ok) return redirectWith(req, "error=meta_token_exchange");
    const shortToken = String(((await tokenRes.json()) as { access_token?: string }).access_token ?? "");
    if (!shortToken) return redirectWith(req, "error=meta_no_token");

    // 2. Short-lived -> long-lived user token, then discover Pages + IG accounts.
    const longToken = await exchangeLongLivedUserToken(shortToken);
    const discovered = await discoverMetaAccounts(longToken);
    if (discovered.length === 0) return redirectWith(req, "error=meta_no_pages");

    const { workspaceId } = context;
    let connected = 0;
    for (const acct of discovered) {
      const caps = acct.network === "facebook" ? facebookLiveAdapter.capabilities() : instagramLiveAdapter.capabilities();
      const data = {
        displayName: acct.displayName,
        handle: acct.handle,
        encryptedCreds: encryptCreds({ pageToken: acct.pageToken }),
        status: "connected",
        capabilitiesJson: JSON.stringify(caps),
      };
      // Reconnecting an account this workspace already has refreshes its token.
      const existing = await prisma.socialAccount.findFirst({
        where: { workspaceId, network: acct.network, externalId: acct.externalId },
      });
      if (existing) {
        await prisma.socialAccount.update({ where: { id: existing.id }, data });
      } else {
        await prisma.socialAccount.create({
          data: { ...data, workspaceId, network: acct.network, externalId: acct.externalId },
        });
      }
      connected++;
    }

    await prisma.auditLog.create({
      data: { workspaceId: context.workspaceId, userId: context.user.id, action: "account.connect", detail: `meta:${connected} account(s) (oauth)` },
    });

    const res = redirectWith(req, `ok=meta_connected_${connected}`);
    res.cookies.delete(oauthStateCookieName("meta"));
    return res;
  } catch {
    return redirectWith(req, "error=meta_oauth_failed");
  }
}
