// Completes Bluesky OAuth: the client library validates the response (state, issuer,
// PKCE, DPoP) and stores the session; we check our own state binding, look up the
// profile, and store the account (credentials hold only the DID — tokens stay in the
// encrypted OAuth session store).

import { NextResponse, type NextRequest } from "next/server";
import { Agent } from "@atproto/api";
import { can } from "@/lib/auth/permissions";
import { getWorkspaceContext } from "@/lib/auth/workspace";
import { oauthStateCookieName, verifyOAuthState } from "@/lib/auth/oauth-state";
import { accountsRedirect, finishCallback, upsertOAuthAccount } from "@/lib/auth/oauth-flow";
import { blueskyOAuthClient, isBlueskyOAuthEnabled } from "@/lib/adapters/bluesky-oauth";
import { blueskyAdapter } from "@/lib/adapters/bluesky";

export async function GET(req: NextRequest) {
  const context = await getWorkspaceContext();
  if (!context) return NextResponse.redirect(new URL("/login", req.url));
  if (!can(context.role, "manage_accounts")) return accountsRedirect(req, "error=bluesky_forbidden");
  if (!isBlueskyOAuthEnabled()) return accountsRedirect(req, "error=bluesky_not_configured");
  const params = req.nextUrl.searchParams;
  if (params.get("error")) return accountsRedirect(req, "error=bluesky_denied");

  const client = await blueskyOAuthClient();
  let result: Awaited<ReturnType<typeof client.callback>>;
  try {
    result = await client.callback(params);
  } catch {
    return accountsRedirect(req, "error=bluesky_oauth_failed");
  }
  const { session, state } = result;
  const bound = await verifyOAuthState("bluesky", req.cookies.get(oauthStateCookieName("bluesky"))?.value, state ?? null, {
    userId: context.user.id,
    workspaceId: context.workspaceId,
  });
  if (!bound) {
    await client.revoke(session.did).catch(() => {});
    return accountsRedirect(req, "error=bluesky_state_mismatch");
  }

  try {
    const profile = await new Agent(session).getProfile({ actor: session.did });
    await upsertOAuthAccount(context, {
      network: "bluesky",
      externalId: session.did,
      handle: profile.data.handle,
      displayName: profile.data.displayName || profile.data.handle,
      creds: { oauth: "1", did: session.did },
      capabilities: blueskyAdapter.capabilities(),
    });
  } catch {
    return accountsRedirect(req, "error=bluesky_oauth_failed");
  }
  return finishCallback(req, "bluesky", "ok=bluesky_connected");
}
