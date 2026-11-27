// Begins Bluesky OAuth for a handle (e.g. ?handle=brand.bsky.social). Admins only;
// our own state token (bound to the user + workspace) rides along in the client's
// state and is checked on the callback.

import { NextResponse, type NextRequest } from "next/server";
import { can } from "@/lib/auth/permissions";
import { getWorkspaceContext } from "@/lib/auth/workspace";
import { createOAuthState, oauthCookieOptions, oauthStateCookieName } from "@/lib/auth/oauth-state";
import { accountsRedirect } from "@/lib/auth/oauth-flow";
import { BLUESKY_OAUTH_SCOPE, blueskyOAuthClient, isBlueskyOAuthEnabled } from "@/lib/adapters/bluesky-oauth";

export async function GET(req: NextRequest) {
  const context = await getWorkspaceContext();
  if (!context) return NextResponse.redirect(new URL("/login", req.url));
  if (!can(context.role, "manage_accounts")) return accountsRedirect(req, "error=bluesky_forbidden");
  if (!isBlueskyOAuthEnabled()) return accountsRedirect(req, "error=bluesky_not_configured");
  const handle = (req.nextUrl.searchParams.get("handle") ?? "").trim().replace(/^@/, "");
  if (!handle || handle.length > 253) return accountsRedirect(req, "error=bluesky_handle_required");

  const { state, cookie } = await createOAuthState("bluesky", { userId: context.user.id, workspaceId: context.workspaceId });
  let url: URL;
  try {
    url = await (await blueskyOAuthClient()).authorize(handle, { state, scope: BLUESKY_OAUTH_SCOPE });
  } catch {
    return accountsRedirect(req, "error=bluesky_handle_not_found");
  }
  const res = NextResponse.redirect(url.toString());
  res.cookies.set(oauthStateCookieName("bluesky"), cookie, oauthCookieOptions());
  return res;
}
