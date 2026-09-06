// Completes the Reddit OAuth2 flow: verifies state, exchanges the code for a
// permanent refresh token, looks up the account, and stores it with the refresh
// token encrypted at rest.

import { NextResponse } from "next/server";
import { prisma } from "@/lib/db/client";
import { getSessionUser } from "@/lib/auth/session";
import { encryptCreds } from "@/lib/crypto/tokens";
import { redditLiveAdapter, redditUserAgent } from "@/lib/adapters/reddit";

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
  const err = url.searchParams.get("error");
  if (err) return redirectWith(req, `error=reddit_${err}`);

  const cookieState = req.headers
    .get("cookie")
    ?.split(";")
    .map((c) => c.trim())
    .find((c) => c.startsWith("reddit_oauth_state="))
    ?.split("=")[1];

  if (!code || !state || !cookieState || state !== cookieState) {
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

    await prisma.socialAccount.create({
      data: {
        workspaceId: await defaultWorkspaceId(),
        network: "reddit",
        externalId: me.id ? `t2_${me.id}` : handle,
        displayName: `u/${handle}`,
        handle,
        encryptedCreds: encryptCreds({ refreshToken: token.refresh_token }),
        status: "connected",
        capabilitiesJson: JSON.stringify(redditLiveAdapter.capabilities()),
      },
    });
    await prisma.auditLog.create({
      data: { userId: user.id, action: "account.connect", detail: `reddit:${handle} (oauth)` },
    });

    const res = redirectWith(req, "ok=reddit_connected");
    res.cookies.delete("reddit_oauth_state");
    return res;
  } catch {
    return redirectWith(req, "error=reddit_oauth_failed");
  }
}
