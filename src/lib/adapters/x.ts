// X (Twitter) adapter — REAL implementation, POST-ONLY (per the $0-budget decision).
// The free X API tier is essentially write-only, so this adapter implements publish
// via POST /2/tweets and nothing else; inbox/analytics/DMs stay disabled through
// capabilities(). Active only when X OAuth env is configured (isXConfigured);
// otherwise the registry uses the stub.
//
// Auth: OAuth 2.0 Authorization Code with PKCE + offline.access (see /api/oauth/x/*).
// Access tokens last ~2 hours and X rotates the refresh token on every refresh, so
// tokens go through the token store, which refreshes when needed and persists the
// rotated refresh token.

import type {
  Capabilities,
  ConnectInput,
  Draft,
  InboxMessage,
  MetricPoint,
  PublishResult,
} from "@/lib/shared/types";
import type { AdapterAccount, ConnectResult, SocialAdapter } from "./types";
import { getFreshAccessToken, type TokenSet } from "./token-store";

export const X_TOKEN_URL = "https://api.twitter.com/2/oauth2/token";
export const X_SCOPES = ["tweet.read", "tweet.write", "users.read", "offline.access"].join(" ");

export function isXConfigured(): boolean {
  return Boolean(process.env.X_CLIENT_ID && process.env.X_CLIENT_SECRET);
}

async function refreshXToken(refreshToken: string): Promise<TokenSet> {
  const auth = "Basic " + Buffer.from(`${process.env.X_CLIENT_ID}:${process.env.X_CLIENT_SECRET}`).toString("base64");
  const res = await fetch(X_TOKEN_URL, {
    method: "POST",
    headers: { Authorization: auth, "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: refreshToken,
      client_id: process.env.X_CLIENT_ID ?? "",
    }),
  });
  const json = (await res.json()) as { access_token?: string; refresh_token?: string; expires_in?: number; error_description?: string };
  if (!res.ok || !json.access_token) {
    throw new Error(`X token refresh failed (${res.status}): ${json.error_description ?? ""} — reconnect X if this persists.`);
  }
  return {
    accessToken: json.access_token,
    refreshToken: json.refresh_token,
    expiresAt: String(Date.now() + (json.expires_in ?? 7200) * 1000),
  };
}

export const xLiveAdapter: SocialAdapter = {
  network: "x",

  capabilities(): Capabilities {
    return {
      publish: true,
      schedule: true,
      // $0 budget -> post-only. Reads/DMs/analytics need a paid tier.
      inbox: { comments: false, mentions: false, dms: false },
      analytics: false,
      notes: [
        "Live free tier: POST-ONLY. Inbox, DMs, and analytics require a paid X API tier.",
        "Text only for now — attached images aren't sent to X yet.",
      ],
      limits: { maxChars: 280, maxMedia: 0 },
    };
  },

  async connect(_input: ConnectInput): Promise<ConnectResult> {
    throw new Error("Connect X through the OAuth flow, not the credential form.");
  },

  async publish(account: AdapterAccount, draft: Draft): Promise<PublishResult> {
    const token = await getFreshAccessToken(account, refreshXToken);
    const res = await fetch("https://api.twitter.com/2/tweets", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ text: draft.body }),
    });
    const json = (await res.json()) as { data?: { id?: string }; detail?: string; title?: string };
    if (!res.ok) throw new Error(`X publish failed (${res.status}): ${json.detail ?? json.title ?? ""}`);
    const id = json.data?.id ?? "";
    return { externalPostId: id, permalink: `https://x.com/${account.handle}/status/${id}` };
  },

  // Post-only: no inbox / replies / analytics on the free tier.
  async fetchInbox(_account: AdapterAccount): Promise<InboxMessage[]> {
    return [];
  },
  async reply(): Promise<void> {
    throw new Error("X replies require a paid API tier (post-only on the $0 tier).");
  },
  async fetchMetrics(_account: AdapterAccount): Promise<MetricPoint[]> {
    return [];
  },
};
