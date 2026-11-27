// Bluesky sign-in with AT Protocol OAuth (instead of an app password).
//
// SocialTroll is a confidential OAuth client: Bluesky's servers fetch our client
// metadata from <PUBLIC_BASE_URL>/api/oauth/bluesky/client-metadata.json and our
// public key from …/jwks.json, and we sign token requests with the private key in
// BLUESKY_OAUTH_PRIVATE_KEY (generate one with `npm run bluesky:oauth-key`).
// Tokens are DPoP-bound and refreshed by the client library; state and sessions
// live encrypted in OAuthStoreEntry. Refresh tokens are single-use, so refreshes
// are serialized across processes (web + worker) with a lock row in the database.
//
// Enabled when PUBLIC_BASE_URL is https and BLUESKY_OAUTH_PRIVATE_KEY is set; app
// passwords keep working either way. Not "server-only": the worker restores
// sessions to publish and sync.

import type { NodeOAuthClient, NodeSavedSession, NodeSavedState, RuntimeLock } from "@atproto/oauth-client-node";
import { prisma } from "@/lib/db/client";
import { decrypt, encrypt } from "@/lib/crypto/tokens";

// Chat scope included so Bluesky DMs work without the app-password checkbox.
export const BLUESKY_OAUTH_SCOPE = "atproto transition:generic transition:chat.bsky";
const KEY_ID = "socialtroll-1";
const STATE_TTL_MS = 60 * 60_000;
const LOCK_TTL_MS = 30_000;

// The atproto OAuth stack is ESM-only; a dynamic import loads it correctly from the
// CommonJS worker/scripts (tsx) as well as from Next's bundle.
const oauthLib = () => import("@atproto/oauth-client-node");

export function publicBase(): string | null {
  const base = process.env.PUBLIC_BASE_URL?.trim().replace(/\/+$/, "");
  return base && base.startsWith("https://") ? base : null;
}

export function isBlueskyOAuthEnabled(): boolean {
  return Boolean(publicBase() && process.env.BLUESKY_OAUTH_PRIVATE_KEY?.trim());
}

export function blueskyClientMetadata(base: string) {
  return {
    client_id: `${base}/api/oauth/bluesky/client-metadata.json`,
    client_name: "SocialTroll",
    client_uri: base,
    redirect_uris: [`${base}/api/oauth/bluesky/callback`] as [string],
    grant_types: ["authorization_code", "refresh_token"] as ["authorization_code", "refresh_token"],
    response_types: ["code"] as ["code"],
    scope: BLUESKY_OAUTH_SCOPE,
    application_type: "web" as const,
    token_endpoint_auth_method: "private_key_jwt" as const,
    token_endpoint_auth_signing_alg: "ES256",
    dpop_bound_access_tokens: true,
    jwks_uri: `${base}/api/oauth/bluesky/jwks.json`,
  };
}

// Encrypted key/value rows: "state:<key>" and "session:<did>".
function dbStore<V>(prefix: string, ttlMs?: number) {
  return {
    async get(key: string): Promise<V | undefined> {
      const row = await prisma.oAuthStoreEntry.findUnique({ where: { key: `${prefix}${key}` } });
      if (!row) return undefined;
      if (row.expiresAt && row.expiresAt.getTime() < Date.now()) {
        await prisma.oAuthStoreEntry.delete({ where: { key: row.key } }).catch(() => {});
        return undefined;
      }
      return JSON.parse(decrypt(row.value)) as V;
    },
    async set(key: string, value: V): Promise<void> {
      const data = { value: encrypt(JSON.stringify(value)), expiresAt: ttlMs ? new Date(Date.now() + ttlMs) : null };
      await prisma.oAuthStoreEntry.upsert({ where: { key: `${prefix}${key}` }, create: { key: `${prefix}${key}`, ...data }, update: data });
    },
    async del(key: string): Promise<void> {
      await prisma.oAuthStoreEntry.deleteMany({ where: { key: `${prefix}${key}` } });
    },
  };
}

// Cross-process lock: whoever creates the "lock:<name>" row holds it; stale locks expire.
export const dbLock: RuntimeLock = async (name, fn) => {
  const key = `lock:${name}`;
  const deadline = Date.now() + LOCK_TTL_MS;
  for (;;) {
    await prisma.oAuthStoreEntry.deleteMany({ where: { key, expiresAt: { lt: new Date() } } });
    // Look first so contention doesn't spam the DB error log; the create below still
    // decides the race (unique key) when two processes arrive at the same instant.
    const held = await prisma.oAuthStoreEntry.findUnique({ where: { key }, select: { key: true } });
    if (!held) {
      try {
        await prisma.oAuthStoreEntry.create({ data: { key, value: "1", expiresAt: new Date(Date.now() + LOCK_TTL_MS) } });
        break;
      } catch {
        // lost the race
      }
    }
    if (Date.now() > deadline) throw new Error(`Timed out waiting for lock ${name}`);
    await new Promise((r) => setTimeout(r, 100 + Math.random() * 150));
  }
  try {
    return await fn();
  } finally {
    await prisma.oAuthStoreEntry.deleteMany({ where: { key } });
  }
};

let cached: { key: string; client: Promise<NodeOAuthClient> } | null = null;

export function blueskyOAuthClient(): Promise<NodeOAuthClient> {
  const base = publicBase();
  const pk = process.env.BLUESKY_OAUTH_PRIVATE_KEY?.trim();
  if (!base || !pk) throw new Error("Bluesky OAuth needs an https PUBLIC_BASE_URL and BLUESKY_OAUTH_PRIVATE_KEY.");
  const cacheKey = `${base}|${pk}`;
  if (cached?.key !== cacheKey) {
    cached = {
      key: cacheKey,
      client: (async () => {
        const { JoseKey, NodeOAuthClient } = await oauthLib();
        return new NodeOAuthClient({
          clientMetadata: blueskyClientMetadata(base),
          keyset: [await JoseKey.fromImportable(pk, KEY_ID)],
          stateStore: dbStore<NodeSavedState>("state:", STATE_TTL_MS),
          sessionStore: dbStore<NodeSavedSession>("session:"),
          requestLock: dbLock,
        });
      })(),
    };
  }
  return cached.client;
}

// Public JWKS for the private key (served at /api/oauth/bluesky/jwks.json).
export async function blueskyPublicJwks(): Promise<unknown> {
  return (await blueskyOAuthClient()).jwks;
}

// A fresh ES256 private key as JWK JSON, for BLUESKY_OAUTH_PRIVATE_KEY.
export async function generateBlueskyOAuthKey(): Promise<string> {
  const { JoseKey } = await oauthLib();
  const key = await JoseKey.generate(["ES256"], KEY_ID);
  return JSON.stringify(key.privateJwk);
}

// Forget a DID's session (on disconnect).
export async function forgetBlueskySession(did: string): Promise<void> {
  await prisma.oAuthStoreEntry.deleteMany({ where: { key: `session:${did}` } });
}
