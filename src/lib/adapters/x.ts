// X (Twitter) adapter — REAL implementation, POST-ONLY (per the $0-budget decision).
// The free X API tier is essentially write-only, so this adapter implements publish
// via POST /2/tweets and nothing else; inbox/analytics/DMs stay disabled through
// capabilities(). Active only when X OAuth env is configured (isXConfigured);
// otherwise the registry uses the stub.
//
// Auth: OAuth 2.0 Authorization Code with PKCE + offline.access (see /api/oauth/x/*).
// Note: X rotates the refresh token on every refresh, so production hardening must
// persist the rotated token. For post-only + deferred live validation, publish uses
// the stored access token directly (a documented follow-up).

import type {
  Capabilities,
  ConnectInput,
  Draft,
  InboxMessage,
  MetricPoint,
  PublishResult,
} from "@/lib/shared/types";
import type { AdapterAccount, ConnectResult, SocialAdapter } from "./types";

export const X_TOKEN_URL = "https://api.twitter.com/2/oauth2/token";
export const X_SCOPES = ["tweet.read", "tweet.write", "users.read", "offline.access"].join(" ");

export function isXConfigured(): boolean {
  return Boolean(process.env.X_CLIENT_ID && process.env.X_CLIENT_SECRET);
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
      notes: ["Live free tier: POST-ONLY. Inbox, DMs, and analytics require a paid X API tier."],
      limits: { maxChars: 280, maxMedia: 4 },
    };
  },

  async connect(_input: ConnectInput): Promise<ConnectResult> {
    throw new Error("Connect X through the OAuth flow, not the credential form.");
  },

  async publish(account: AdapterAccount, draft: Draft): Promise<PublishResult> {
    const token = account.creds?.accessToken;
    if (!token) throw new Error("X account is missing its access token — reconnect via OAuth.");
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
