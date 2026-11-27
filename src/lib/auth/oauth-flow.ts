// Shared plumbing for OAuth connect routes: admin-only start, state bound to the
// initiating user + workspace (see oauth-state.ts), and an upsert that refreshes an
// already-connected account instead of duplicating it.

import "server-only";

import { NextResponse, type NextRequest } from "next/server";
import { prisma } from "@/lib/db/client";
import { can } from "@/lib/auth/permissions";
import { getWorkspaceContext, type WorkspaceContext } from "@/lib/auth/workspace";
import { createOAuthState, oauthCookieOptions, oauthStateCookieName, verifyOAuthState } from "@/lib/auth/oauth-state";
import { encryptCreds } from "@/lib/crypto/tokens";
import type { Capabilities, Network } from "@/lib/shared/types";

export function accountsRedirect(req: Request, params: string): NextResponse {
  return NextResponse.redirect(new URL(`/accounts?${params}`, req.url));
}

export function callbackUri(req: Request, provider: string, configured?: string): string {
  return configured || new URL(`/api/oauth/${provider}/callback`, req.url).toString();
}

export async function startOAuth(
  req: NextRequest,
  provider: string,
  opts: { configured: boolean; authorizeUrl: (state: string) => URL },
): Promise<NextResponse> {
  const context = await getWorkspaceContext();
  if (!context) return NextResponse.redirect(new URL("/login", req.url));
  if (!can(context.role, "manage_accounts")) return accountsRedirect(req, `error=${provider}_forbidden`);
  if (!opts.configured) return accountsRedirect(req, `error=${provider}_not_configured`);

  const { state, cookie } = await createOAuthState(provider, {
    userId: context.user.id,
    workspaceId: context.workspaceId,
  });
  const res = NextResponse.redirect(opts.authorizeUrl(state).toString());
  res.cookies.set(oauthStateCookieName(provider), cookie, oauthCookieOptions());
  return res;
}

// Validates the callback; returns the caller's context + auth code, or a redirect to send.
export async function beginCallback(
  req: NextRequest,
  provider: string,
): Promise<{ context: WorkspaceContext; code: string; response?: undefined } | { response: NextResponse }> {
  const context = await getWorkspaceContext();
  if (!context) return { response: NextResponse.redirect(new URL("/login", req.url)) };
  if (!can(context.role, "manage_accounts")) return { response: accountsRedirect(req, `error=${provider}_forbidden`) };

  const url = new URL(req.url);
  if (url.searchParams.get("error")) return { response: accountsRedirect(req, `error=${provider}_denied`) };
  const code = url.searchParams.get("code");
  const bound = await verifyOAuthState(
    provider,
    req.cookies.get(oauthStateCookieName(provider))?.value,
    url.searchParams.get("state"),
    { userId: context.user.id, workspaceId: context.workspaceId },
  );
  if (!code || !bound) return { response: accountsRedirect(req, `error=${provider}_state_mismatch`) };
  return { context, code };
}

export async function upsertOAuthAccount(
  context: WorkspaceContext,
  input: {
    network: Network;
    externalId: string;
    handle: string;
    displayName: string;
    creds: Record<string, string>;
    capabilities: Capabilities;
  },
): Promise<void> {
  const data = {
    handle: input.handle,
    displayName: input.displayName,
    encryptedCreds: encryptCreds(input.creds),
    status: "connected",
    capabilitiesJson: JSON.stringify(input.capabilities),
  };
  const existing = await prisma.socialAccount.findFirst({
    where: { workspaceId: context.workspaceId, network: input.network, externalId: input.externalId },
  });
  if (existing) {
    await prisma.socialAccount.update({ where: { id: existing.id }, data });
  } else {
    await prisma.socialAccount.create({
      data: { ...data, workspaceId: context.workspaceId, network: input.network, externalId: input.externalId },
    });
  }
  await prisma.auditLog.create({
    data: {
      workspaceId: context.workspaceId, userId: context.user.id,
      action: existing ? "account.reconnect" : "account.connect",
      detail: `${input.network}:${input.handle} (oauth)`,
    },
  });
}

export function finishCallback(req: Request, provider: string, params: string): NextResponse {
  const res = accountsRedirect(req, params);
  res.cookies.delete(oauthStateCookieName(provider));
  return res;
}
