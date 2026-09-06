// Completes the Meta OAuth flow: verifies state, exchanges the code for a
// long-lived user token, discovers Pages + linked Instagram accounts, and stores
// one SocialAccount per Page / IG account with its page token encrypted at rest.

import { NextResponse } from "next/server";
import { prisma } from "@/lib/db/client";
import { getSessionUser } from "@/lib/auth/session";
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

async function defaultWorkspaceId(): Promise<string> {
  const ws = await prisma.workspace.findFirst({ orderBy: { createdAt: "asc" } });
  if (ws) return ws.id;
  return (await prisma.workspace.create({ data: { name: "Default Workspace" } })).id;
}

export async function GET(req: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.redirect(new URL("/login", req.url));

  const url = new URL(req.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  if (url.searchParams.get("error")) return redirectWith(req, "error=meta_denied");

  const cookieState = req.headers
    .get("cookie")
    ?.split(";")
    .map((c) => c.trim())
    .find((c) => c.startsWith("meta_oauth_state="))
    ?.split("=")[1];

  if (!code || !state || !cookieState || state !== cookieState) {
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

    const workspaceId = await defaultWorkspaceId();
    let created = 0;
    for (const acct of discovered) {
      const caps = acct.network === "facebook" ? facebookLiveAdapter.capabilities() : instagramLiveAdapter.capabilities();
      // Skip if this exact account is already connected.
      const exists = await prisma.socialAccount.findFirst({
        where: { network: acct.network, externalId: acct.externalId },
      });
      if (exists) continue;
      await prisma.socialAccount.create({
        data: {
          workspaceId,
          network: acct.network,
          externalId: acct.externalId,
          displayName: acct.displayName,
          handle: acct.handle,
          encryptedCreds: encryptCreds({ pageToken: acct.pageToken }),
          status: "connected",
          capabilitiesJson: JSON.stringify(caps),
        },
      });
      created++;
    }

    await prisma.auditLog.create({
      data: { userId: user.id, action: "account.connect", detail: `meta:${created} account(s) (oauth)` },
    });

    const res = redirectWith(req, `ok=meta_connected_${created}`);
    res.cookies.delete("meta_oauth_state");
    return res;
  } catch {
    return redirectWith(req, "error=meta_oauth_failed");
  }
}
