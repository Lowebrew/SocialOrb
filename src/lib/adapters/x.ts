// X (Twitter) adapter — REAL implementation, POST-ONLY (per the $0-budget decision).
// The free X API tier is essentially write-only, so this adapter implements publish
// via POST /2/tweets (with up to 4 images: POST /2/media/upload, alt text via
// POST /2/media/metadata) and nothing else; inbox/analytics/DMs stay disabled through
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
import { PermanentPublishError } from "./types";
import { getFreshAccessToken, type TokenSet } from "./token-store";
import { readMediaBytes } from "@/lib/media/store";
import { fitJpegWithin } from "@/lib/media/image";
import { logger } from "@/lib/log";

const log = logger("x");

export const X_TOKEN_URL = "https://api.twitter.com/2/oauth2/token";
// media.write lets us attach images. Accounts connected before it was added must
// reconnect once (X returns 403 on upload otherwise).
export const X_SCOPES = ["tweet.read", "tweet.write", "users.read", "media.write", "offline.access"].join(" ");
const X_MEDIA_UPLOAD_URL = "https://api.x.com/2/media/upload";
const X_MEDIA_METADATA_URL = "https://api.x.com/2/media/metadata";
const X_IMAGE_MAX_BYTES = 5 * 1024 * 1024; // tweet_image limit
const X_MAX_IMAGES = 4;

async function errorDetail(res: Response): Promise<string> {
  const text = await res.text();
  try {
    const j = JSON.parse(text) as { detail?: string; title?: string; errors?: { message?: string }[] };
    return j.detail ?? j.errors?.[0]?.message ?? j.title ?? text;
  } catch {
    return text;
  }
}

// Upload one image (simple upload; images are small) and set its alt text.
// Returns the media id to attach to the post.
async function uploadImage(token: string, assetId: string, alt?: string): Promise<string> {
  const img = await fitJpegWithin(await readMediaBytes(assetId), X_IMAGE_MAX_BYTES);
  const form = new FormData();
  form.set("media", new Blob([img.bytes], { type: "image/jpeg" }), `${assetId}.jpg`);
  form.set("media_category", "tweet_image");
  const res = await fetch(X_MEDIA_UPLOAD_URL, { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: form });
  if (res.status === 401 || res.status === 403) {
    throw new PermanentPublishError(
      `X refused the image upload (${res.status}). Reconnect X on the Accounts page so SocialTroll can upload media (media.write).`,
    );
  }
  if (!res.ok) throw new Error(`X image upload failed (${res.status}): ${await errorDetail(res)}`);
  const json = (await res.json()) as { data?: { id?: string } };
  const id = json.data?.id;
  if (!id) throw new Error("X image upload returned no media id.");

  if (alt?.trim()) {
    // Alt text is best-effort: a failure here shouldn't stop the post going out.
    const meta = await fetch(X_MEDIA_METADATA_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ id, metadata: { alt_text: { text: alt.trim().slice(0, 1000) } } }),
    }).catch(() => null);
    if (meta && !meta.ok) log.warn("alt text not set", { mediaId: id, status: meta.status });
  }
  return id;
}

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
        "Up to 4 images per post, with alt text. Accounts connected before image support must reconnect once.",
      ],
      limits: { maxChars: 280, maxMedia: X_MAX_IMAGES },
    };
  },

  async connect(_input: ConnectInput): Promise<ConnectResult> {
    throw new Error("Connect X through the OAuth flow, not the credential form.");
  },

  async publish(account: AdapterAccount, draft: Draft): Promise<PublishResult> {
    const token = await getFreshAccessToken(account, refreshXToken);
    const mediaIds: string[] = [];
    for (const m of draft.media.slice(0, X_MAX_IMAGES)) mediaIds.push(await uploadImage(token, m.assetId, m.alt));
    const res = await fetch("https://api.twitter.com/2/tweets", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ text: draft.body, ...(mediaIds.length ? { media: { media_ids: mediaIds } } : {}) }),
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
