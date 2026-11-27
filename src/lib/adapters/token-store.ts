// Access-token lifecycle for networks whose access tokens expire quickly and whose
// refresh tokens may rotate on use (TikTok, Twitch). Reuses the stored access
// token while it's valid; otherwise refreshes and PERSISTS the new token set, so a
// rotated refresh token is never lost.

import { prisma } from "@/lib/db/client";
import { encryptCreds } from "@/lib/crypto/tokens";
import type { AdapterAccount, AdapterCreds } from "./types";
import { PermanentPublishError } from "./types";

export interface TokenSet {
  accessToken: string;
  refreshToken?: string;
  expiresAt: string; // epoch ms, as a string (creds are a string map)
}

const EXPIRY_SKEW_MS = 60_000;

export function tokenStillValid(creds: AdapterCreds | undefined, now = Date.now()): boolean {
  return Boolean(creds?.accessToken) && Number(creds?.expiresAt) - EXPIRY_SKEW_MS > now;
}

export async function getFreshAccessToken(
  account: AdapterAccount,
  refresh: (refreshToken: string) => Promise<TokenSet>,
): Promise<string> {
  const creds = account.creds ?? {};
  if (tokenStillValid(creds)) return creds.accessToken;
  if (!creds.refreshToken) {
    throw new PermanentPublishError(`${account.network} account is missing its refresh token — reconnect it on the Accounts page.`);
  }

  const next = await refresh(creds.refreshToken);
  const merged: AdapterCreds = {
    ...creds,
    accessToken: next.accessToken,
    expiresAt: next.expiresAt,
    refreshToken: next.refreshToken || creds.refreshToken,
  };
  account.creds = merged;
  await prisma.socialAccount.update({ where: { id: account.id }, data: { encryptedCreds: encryptCreds(merged) } });
  return merged.accessToken;
}
