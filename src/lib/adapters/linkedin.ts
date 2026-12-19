// LinkedIn adapter — REAL implementation, POST-ONLY (the public API is write-only
// for members). Publishing goes through the Posts API (POST /rest/posts) with the
// w_member_social scope: text plus at most one image (uploaded via the Images API:
// initializeUpload -> PUT the bytes -> reference the urn:li:image in the post).
// Reading anything back — your own posts, comments, analytics — needs LinkedIn's
// approval-gated Marketing / Community Management products, so inbox and analytics
// stay disabled through capabilities(). Active when LinkedIn OAuth env is configured
// (isLinkedInConfigured); otherwise the registry uses the stub.
//
// Auth: "Sign In with LinkedIn" OAuth 2.0 Authorization Code + PKCE with the
// offline_access scope (see /api/oauth/linkedin/*). Member access tokens last ~60
// days and LinkedIn may rotate the refresh token, so tokens go through the token
// store, which refreshes when needed and persists the rotated refresh token.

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

export const LINKEDIN_TOKEN_URL = "https://www.linkedin.com/oauth/v2/accessToken";
// openid+profile identify the member; w_member_social publishes posts; offline_access
// is what makes LinkedIn hand out a refresh token.
export const LINKEDIN_SCOPES = ["openid", "profile", "w_member_social", "offline_access"].join(" ");
const API = "https://api.linkedin.com";
// LinkedIn retires its monthly API versions on a published schedule (each version is
// supported at least a year). 202611 sunsets Nov 16, 2027; override via env when it
// gets closer: https://learn.microsoft.com/en-us/linkedin/marketing/integrations/migrations
const LINKEDIN_API_VERSION = () => process.env.LINKEDIN_API_VERSION || "202611";
const LINKEDIN_MAX_CHARS = 3000; // commentary limit
const LINKEDIN_MAX_IMAGES = 1; // the Posts API attaches one image per post
const LINKEDIN_IMAGE_MAX_BYTES = 5 * 1024 * 1024;
const LINKEDIN_TOKEN_TTL_S = 60 * 24 * 60 * 60; // ~60 days, fallback when expires_in is absent

function restHeaders(token: string): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
    "LinkedIn-Version": LINKEDIN_API_VERSION(),
    "X-Restli-Protocol-Version": "2.0.0",
  };
}

async function errorDetail(res: Response): Promise<string> {
  const text = await res.text();
  try {
    const j = JSON.parse(text) as { message?: string; error_description?: string; error?: string };
    return j.message ?? j.error_description ?? j.error ?? text;
  } catch {
    return text;
  }
}

// LinkedIn answers 401/403 when the token lost its scopes or was revoked; the fix
// is a full re-connect, so don't let the retry loop hammer it.
function authFailure(res: Response, what: string): PermanentPublishError {
  return new PermanentPublishError(
    `LinkedIn refused the ${what} (${res.status}). Reconnect LinkedIn on the Accounts page — the app may be missing the w_member_social scope.`,
  );
}

export function isLinkedInConfigured(): boolean {
  return Boolean(process.env.LINKEDIN_CLIENT_ID && process.env.LINKEDIN_CLIENT_SECRET);
}

async function refreshLinkedInToken(refreshToken: string): Promise<TokenSet> {
  // LinkedIn takes the client credentials in the form body (not Basic auth like X).
  const res = await fetch(LINKEDIN_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: refreshToken,
      client_id: process.env.LINKEDIN_CLIENT_ID ?? "",
      client_secret: process.env.LINKEDIN_CLIENT_SECRET ?? "",
    }),
  });
  const json = (await res.json()) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    error_description?: string;
  };
  if (!res.ok || !json.access_token) {
    throw new Error(
      `LinkedIn token refresh failed (${res.status}): ${json.error_description ?? ""} — reconnect LinkedIn if this persists.`
    );
  }
  return {
    accessToken: json.access_token,
    refreshToken: json.refresh_token,
    expiresAt: String(Date.now() + (json.expires_in ?? LINKEDIN_TOKEN_TTL_S) * 1000),
  };
}

// Three steps: ask LinkedIn for an upload slot, PUT the bytes to the returned URL,
// then reference the urn:li:image in the post. Returns the media object (id plus
// optional alt text) for content.media.
async function uploadImage(
  token: string,
  ownerId: string,
  assetId: string,
  alt?: string
): Promise<{ id: string; altText?: string }> {
  const img = await fitJpegWithin(await readMediaBytes(assetId), LINKEDIN_IMAGE_MAX_BYTES);
  const init = await fetch(`${API}/rest/images?action=initializeUpload`, {
    method: "POST",
    headers: restHeaders(token),
    body: JSON.stringify({ initializeUploadRequest: { owner: `urn:li:person:${ownerId}` } }),
  });
  if (init.status === 401 || init.status === 403) throw authFailure(init, "image upload");
  if (!init.ok) throw new Error(`LinkedIn image upload failed (${init.status}): ${await errorDetail(init)}`);
  const initJson = (await init.json()) as {
    value?: { uploadUrl?: string; uploadedImages?: string[]; image?: string };
  };
  const uploadUrl = initJson.value?.uploadUrl;
  const imageUrn = initJson.value?.uploadedImages?.[0] ?? initJson.value?.image;
  if (!uploadUrl || !imageUrn) throw new Error("LinkedIn image upload returned no upload URL.");

  const put = await fetch(uploadUrl, {
    method: "PUT",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "image/jpeg" },
    body: img.bytes,
  });
  if (!put.ok) throw new Error(`LinkedIn image bytes upload failed (${put.status}).`);

  return alt?.trim() ? { id: imageUrn, altText: alt.trim().slice(0, 1000) } : { id: imageUrn };
}

export const linkedinLiveAdapter: SocialAdapter = {
  network: "linkedin",

  capabilities(): Capabilities {
    return {
      publish: true,
      schedule: true,
      // The public API is write-only for members: reading posts/comments/analytics
      // needs LinkedIn's approval-gated Marketing / Community Management products.
      inbox: { comments: false, mentions: false, dms: false },
      analytics: false,
      notes: [
        "Live via w_member_social: posts to your member feed — text plus up to 1 image (alt text included when provided).",
        "Text is required: LinkedIn has no image-only posts through this API.",
        "Inbox and analytics need LinkedIn's approval-gated Community Management / Marketing API products.",
      ],
      limits: { maxChars: LINKEDIN_MAX_CHARS, maxMedia: LINKEDIN_MAX_IMAGES },
    };
  },

  async connect(_input: ConnectInput): Promise<ConnectResult> {
    throw new Error("Connect LinkedIn through the OAuth flow, not the credential form.");
  },

  async publish(account: AdapterAccount, draft: Draft): Promise<PublishResult> {
    if (!isLinkedInConfigured()) {
      throw new PermanentPublishError(
        "LinkedIn OAuth is not configured — set LINKEDIN_CLIENT_ID / LINKEDIN_CLIENT_SECRET."
      );
    }
    const body = draft.body.trim();
    if (!body) {
      throw new PermanentPublishError(
        "LinkedIn posts need text — image-only posts aren't supported by the Posts API."
      );
    }
    if (!account.externalId) {
      throw new PermanentPublishError(
        `LinkedIn account @${account.handle} has no member id — reconnect it on the Accounts page.`
      );
    }

    const token = await getFreshAccessToken(account, refreshLinkedInToken);
    const media = draft.media.length
      ? await uploadImage(token, account.externalId, draft.media[0].assetId, draft.media[0].alt)
      : undefined;

    const res = await fetch(`${API}/rest/posts`, {
      method: "POST",
      headers: restHeaders(token),
      body: JSON.stringify({
        author: `urn:li:person:${account.externalId}`,
        commentary: body,
        visibility: "PUBLIC",
        distribution: { feedDistribution: "MAIN_FEED", targetEntities: [], thirdPartyDistributionChannels: [] },
        lifecycleState: "PUBLISHED",
        isReshareDisabledByAuthor: false,
        ...(media ? { content: { media } } : {}),
      }),
    });
    if (res.status === 401 || res.status === 403) throw authFailure(res, "post");
    if (!res.ok) throw new Error(`LinkedIn publish failed (${res.status}): ${await errorDetail(res)}`);
    // The post URN comes back in the x-restli-id response header, not the body.
    const id = res.headers.get("x-restli-id") ?? "";
    if (!id) throw new Error("LinkedIn did not return a post id.");
    return { externalPostId: id, permalink: `https://www.linkedin.com/feed/update/${id}` };
  },

  // Post-only: no inbox / replies / analytics on the public API.
  async fetchInbox(_account: AdapterAccount): Promise<InboxMessage[]> {
    return [];
  },
  async reply(): Promise<void> {
    throw new Error("LinkedIn replies need the approval-gated Community Management API (post-only on the public API).");
  },
  async fetchMetrics(_account: AdapterAccount): Promise<MetricPoint[]> {
    return [];
  },
};