// Completes the X OAuth2 PKCE flow: verifies state, exchanges code + verifier for
// tokens, looks up the user, and stores the account with tokens encrypted at rest.

import { NextResponse } from "next/server";
import { prisma } from "@/lib/db/client";
import { getSessionUser } from "@/lib/auth/session";
import { encryptCreds } from "@/lib/crypto/tokens";
import { xLiveAdapter, X_TOKEN_URL } from "@/lib/adapters/x";

function redirectWith(req: Request, params: string) {
  return NextResponse.redirect(new URL(`/accounts?${params}`, req.url));
}

function cookie(req: Request, name: string): string | undefined {
  return req.headers
    .get("cookie")
    ?.split(";")
    .map((c) => c.trim())
    .find((c) => c.startsWith(`${name}=`))
    ?.split("=")[1];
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
  if (url.searchParams.get("error")) return redirectWith(req, "error=x_denied");

  const cookieState = cookie(req, "x_oauth_state");
  const verifier = cookie(req, "x_oauth_verifier");
  if (!code || !state || !cookieState || state !== cookieState || !verifier) {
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

    await prisma.socialAccount.create({
      data: {
        workspaceId: await defaultWorkspaceId(),
        network: "x",
        externalId: me.data?.id ?? handle,
        displayName: me.data?.name ?? handle,
        handle,
        encryptedCreds: encryptCreds({
          accessToken: token.access_token,
          refreshToken: token.refresh_token ?? "",
          expiresAt: String(Date.now() + (token.expires_in ?? 7200) * 1000),
        }),
        status: "connected",
        capabilitiesJson: JSON.stringify(xLiveAdapter.capabilities()),
      },
    });
    await prisma.auditLog.create({
      data: { userId: user.id, action: "account.connect", detail: `x:${handle} (oauth)` },
    });

    const res = redirectWith(req, "ok=x_connected");
    res.cookies.delete("x_oauth_state");
    res.cookies.delete("x_oauth_verifier");
    return res;
  } catch {
    return redirectWith(req, "error=x_oauth_failed");
  }
}
