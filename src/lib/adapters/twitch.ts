// Twitch adapter — REAL implementation over the Twitch Helix API. Active only when
// Twitch OAuth env is configured (isTwitchConfigured); otherwise the stub is used.
//
// Twitch is a streaming platform: there are no feed posts (publish: false). Chat
// would be the natural "inbox", but Twitch has no chat-history API — messages only
// arrive over a live EventSub/IRC connection, which this poll-based app doesn't
// hold yet — so the live adapter reports no inbox. Analytics = follower count.
// Access tokens expire in hours and refresh tokens can rotate, so tokens are
// persisted via the token store.

import type { Capabilities, ConnectInput, InboxMessage, MetricPoint, PublishResult } from "@/lib/shared/types";
import type { AdapterAccount, ConnectResult, SocialAdapter } from "./types";
import { PermanentPublishError } from "./types";
import { getFreshAccessToken, type TokenSet } from "./token-store";

const HELIX = "https://api.twitch.tv/helix";
export const TWITCH_AUTHORIZE_URL = "https://id.twitch.tv/oauth2/authorize";
const TWITCH_TOKEN_URL = "https://id.twitch.tv/oauth2/token";
export const TWITCH_SCOPES = "moderator:read:followers";

export function isTwitchConfigured(): boolean {
  return Boolean(process.env.TWITCH_CLIENT_ID && process.env.TWITCH_CLIENT_SECRET);
}

export async function twitchTokenRequest(params: Record<string, string>): Promise<TokenSet> {
  const res = await fetch(TWITCH_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: process.env.TWITCH_CLIENT_ID ?? "",
      client_secret: process.env.TWITCH_CLIENT_SECRET ?? "",
      ...params,
    }),
  });
  const json = (await res.json()) as { access_token?: string; refresh_token?: string; expires_in?: number; message?: string };
  if (!res.ok || !json.access_token) throw new Error(`Twitch token request failed (${res.status}): ${json.message ?? ""}`);
  return {
    accessToken: json.access_token,
    refreshToken: json.refresh_token,
    expiresAt: String(Date.now() + (json.expires_in ?? 3600) * 1000),
  };
}

function tokenFor(account: AdapterAccount): Promise<string> {
  return getFreshAccessToken(account, (refreshToken) =>
    twitchTokenRequest({ grant_type: "refresh_token", refresh_token: refreshToken }),
  );
}

async function helix<T>(token: string, path: string): Promise<T> {
  const res = await fetch(`${HELIX}${path}`, {
    headers: { Authorization: `Bearer ${token}`, "Client-Id": process.env.TWITCH_CLIENT_ID ?? "" },
  });
  if (!res.ok) throw new Error(`Twitch API ${path.split("?")[0]} failed (${res.status}): ${await res.text()}`);
  return res.json() as Promise<T>;
}

export async function fetchTwitchUser(token: string): Promise<{ id: string; login: string; displayName: string } | null> {
  const json = await helix<{ data?: { id: string; login: string; display_name: string }[] }>(token, "/users");
  const u = json.data?.[0];
  return u ? { id: u.id, login: u.login, displayName: u.display_name } : null;
}

export const twitchLiveAdapter: SocialAdapter = {
  network: "twitch",

  capabilities(): Capabilities {
    return {
      publish: false,
      schedule: false,
      inbox: { comments: false, mentions: false, dms: false },
      analytics: true,
      notes: [
        "Streaming platform — no feed posts. Live: follower count via the Helix API.",
        "Chat isn't in the inbox: Twitch has no chat-history API (needs a real-time EventSub connection).",
        "Whispers (DMs) are restricted.",
      ],
      limits: { maxChars: 500, maxMedia: 0 },
    };
  },

  async connect(_input: ConnectInput): Promise<ConnectResult> {
    throw new Error("Connect Twitch through the OAuth flow, not the credential form.");
  },

  async publish(): Promise<PublishResult> {
    throw new PermanentPublishError("Twitch has no feed posts to publish.");
  },
  async fetchInbox(_account: AdapterAccount): Promise<InboxMessage[]> {
    return [];
  },
  async reply(): Promise<void> {
    throw new Error("Twitch chat isn't available in the inbox yet.");
  },

  async fetchMetrics(account: AdapterAccount): Promise<MetricPoint[]> {
    if (!account.externalId) throw new Error("Twitch account has no broadcaster id — reconnect it.");
    const token = await tokenFor(account);
    const json = await helix<{ total?: number }>(
      token,
      `/channels/followers?broadcaster_id=${encodeURIComponent(account.externalId)}&first=1`,
    );
    return json.total != null ? [{ kind: "followers", value: json.total }] : [];
  },
};
