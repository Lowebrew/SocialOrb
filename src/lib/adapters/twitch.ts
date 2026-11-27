// Twitch adapter — REAL implementation over the Twitch Helix API. Active only when
// Twitch OAuth env is configured (isTwitchConfigured); otherwise the stub is used.
//
// Twitch is a streaming platform: there are no feed posts (publish: false). Twitch
// has no chat-history API, so the inbox is filled in real time by an EventSub
// WebSocket connection (src/lib/core/twitch-chat.ts): chat messages that @mention
// the channel (or reply to it) and whispers. fetchInbox only reports that
// connection's problems. Replies go back as a chat reply or a whisper.
// Analytics = follower count.
// Access tokens expire in hours and refresh tokens can rotate, so tokens are
// persisted via the token store.

import type { Capabilities, ConnectInput, InboxMessage, MetricPoint, PublishResult } from "@/lib/shared/types";
import type { AdapterAccount, ConnectResult, SocialAdapter } from "./types";
import { InboxPartialError, PermanentPublishError } from "./types";
import { getFreshAccessToken, type TokenSet } from "./token-store";
import { getTwitchChatStatus } from "./twitch-chat-status";

const HELIX = "https://api.twitch.tv/helix";
export const TWITCH_AUTHORIZE_URL = "https://id.twitch.tv/oauth2/authorize";
const TWITCH_TOKEN_URL = "https://id.twitch.tv/oauth2/token";
// Followers, plus reading/sending chat and whispers for the inbox. Accounts
// connected with only moderator:read:followers reconnect once for chat.
export const TWITCH_SCOPES = [
  "moderator:read:followers",
  "user:read:chat",
  "user:write:chat",
  "user:read:whispers",
  "user:manage:whispers",
].join(" ");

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

export function twitchAccessToken(account: AdapterAccount): Promise<string> {
  return tokenFor(account);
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

export async function helixPost(token: string, path: string, body: unknown): Promise<{ status: number; json: unknown }> {
  const res = await fetch(`${HELIX}${path}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Client-Id": process.env.TWITCH_CLIENT_ID ?? "", "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let json: unknown = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  return { status: res.status, json };
}

const helixMessage = (json: unknown) => ((json as { message?: string } | null)?.message ?? JSON.stringify(json)).slice(0, 300);

// Inbox ids: "chat:<messageId>" (a chat message mentioning us) and
// "whisper:<fromUserId>:<whisperId>".
export function parseTwitchInboxId(id: string): { kind: "chat"; messageId: string } | { kind: "whisper"; userId: string } | null {
  let m = id.match(/^chat:(.+)$/);
  if (m) return { kind: "chat", messageId: m[1] };
  m = id.match(/^whisper:([^:]+):/);
  if (m) return { kind: "whisper", userId: m[1] };
  return null;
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
      inbox: { comments: false, mentions: true, dms: true },
      analytics: true,
      notes: [
        "Streaming platform — no feed posts. Live: follower count via the Helix API.",
        "Inbox = chat messages that @mention your channel, and whispers, captured live while the app runs.",
        "Sending whispers needs a verified phone number on the Twitch account.",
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
  // Messages arrive over the live chat connection; this just reports its problems.
  async fetchInbox(account: AdapterAccount): Promise<InboxMessage[]> {
    const problem = getTwitchChatStatus(account.id);
    if (problem) throw new InboxPartialError(problem, []);
    return [];
  },

  async reply(account: AdapterAccount, externalId: string, body: string): Promise<void> {
    const me = account.externalId;
    if (!me) throw new Error("Twitch account has no broadcaster id — reconnect it.");
    const target = parseTwitchInboxId(externalId);
    if (!target) throw new Error("This Twitch item can't be replied to.");
    const token = await tokenFor(account);
    if (target.kind === "chat") {
      const { status, json } = await helixPost(token, "/chat/messages", {
        broadcaster_id: me,
        sender_id: me,
        message: body.slice(0, 500),
        reply_parent_message_id: target.messageId,
      });
      const sent = (json as { data?: { is_sent?: boolean; drop_reason?: { message?: string } }[] } | null)?.data?.[0];
      if (status === 401 || status === 403) throw new Error("Twitch refused the chat message — reconnect Twitch to grant chat access.");
      if (status >= 300 || sent?.is_sent === false) {
        throw new Error(`Twitch didn't send the chat message: ${sent?.drop_reason?.message ?? helixMessage(json)}`);
      }
      return;
    }
    const q = new URLSearchParams({ from_user_id: me, to_user_id: target.userId });
    const { status, json } = await helixPost(token, `/whispers?${q}`, { message: body.slice(0, 500) });
    if (status === 401 || status === 403) {
      throw new Error(`Twitch refused the whisper (${helixMessage(json)}). Whispers need a verified phone number on the account and chat access — reconnect Twitch.`);
    }
    if (status >= 300) throw new Error(`Twitch didn't send the whisper: ${helixMessage(json)}`);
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
