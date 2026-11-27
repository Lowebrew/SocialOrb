// Meta adapter — REAL implementations for Facebook Pages and Instagram Business
// over the Graph API. A single Meta app / OAuth covers both networks. Active only
// when Meta env vars are configured (isMetaConfigured); otherwise the registry
// falls back to the stubs.
//
// Auth model: the OAuth callback exchanges the code for a long-lived USER token,
// then fetches the user's Pages (each with its own PAGE token) and any linked
// Instagram Business accounts, creating one SocialAccount per Page / IG account.
// The (long-lived) page token is what's stored, encrypted, per account.
//
// Constraints reflected here:
//   - Facebook: Pages only (never personal profiles).
//   - Instagram: Business/Creator account linked to a Page; posts REQUIRE media
//     (no text-only posts) — an image URL is taken from Draft.extra.instagram.
//   - DMs (Messenger / IG Messaging) require extra App Review scopes; inbox here
//     implements comments (the common case) and notes DMs as a follow-up.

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

export const GRAPH = "https://graph.facebook.com/v21.0";

export function isMetaConfigured(): boolean {
  return Boolean(process.env.FACEBOOK_APP_ID && process.env.FACEBOOK_APP_SECRET);
}

export const META_SCOPES = [
  "pages_show_list",
  "pages_manage_posts",
  "pages_read_engagement",
  "pages_manage_engagement",
  "pages_manage_metadata",
  "pages_messaging",
  "business_management",
  "read_insights",
  "instagram_basic",
  "instagram_content_publish",
  "instagram_manage_comments",
  "instagram_manage_messages",
].join(",");

async function graph(
  path: string,
  token: string,
  init: { method?: string; params?: Record<string, string> } = {},
): Promise<Record<string, unknown>> {
  const url = new URL(`${GRAPH}${path}`);
  url.searchParams.set("access_token", token);
  for (const [k, v] of Object.entries(init.params ?? {})) url.searchParams.set(k, v);
  const res = await fetch(url, { method: init.method ?? "GET" });
  const json = (await res.json()) as Record<string, unknown>;
  if (!res.ok) {
    const err = (json.error as { message?: string } | undefined)?.message ?? JSON.stringify(json);
    throw new Error(`Graph API ${path} failed (${res.status}): ${err}`);
  }
  return json;
}

// ---- Facebook Pages ----

export const facebookLiveAdapter: SocialAdapter = {
  network: "facebook",

  capabilities(): Capabilities {
    return {
      publish: true,
      schedule: true,
      inbox: { comments: true, mentions: false, dms: false },
      analytics: true,
      notes: [
        "Live Graph API. Pages only (not personal profiles).",
        "Inbox = comments. Messenger DMs aren't synced yet (also need the pages_messaging review scope).",
      ],
      limits: { maxChars: 63206, maxMedia: 10 },
    };
  },

  async connect(_input: ConnectInput): Promise<ConnectResult> {
    throw new Error("Connect Facebook through the Meta OAuth flow, not the credential form.");
  },

  async publish(account: AdapterAccount, draft: Draft): Promise<PublishResult> {
    const pageId = account.externalId;
    const token = account.creds?.pageToken;
    if (!pageId || !token) throw new PermanentPublishError("Facebook account is missing its page token — reconnect.");
    const res = await graph(`/${pageId}/feed`, token, { method: "POST", params: { message: draft.body } });
    const id = String(res.id ?? "");
    return { externalPostId: id, permalink: `https://facebook.com/${id}` };
  },

  async fetchInbox(account: AdapterAccount): Promise<InboxMessage[]> {
    const pageId = account.externalId;
    const token = account.creds?.pageToken;
    if (!pageId || !token) return [];
    // Comments on the page's recent posts. (DM/Messenger sync is a review-gated follow-up.)
    const res = await graph(`/${pageId}/feed`, token, {
      params: { fields: "message,comments{from,message,created_time,permalink_url}", limit: "10" },
    });
    const out: InboxMessage[] = [];
    for (const post of (res.data as { comments?: { data?: Record<string, unknown>[] } }[]) ?? []) {
      for (const c of post.comments?.data ?? []) {
        out.push({
          externalId: String(c.id),
          kind: "comment",
          author: String((c.from as { name?: string } | undefined)?.name ?? "unknown"),
          body: String(c.message ?? ""),
          permalink: c.permalink_url ? String(c.permalink_url) : undefined,
          createdAt: new Date(String(c.created_time ?? Date.now())),
        });
      }
    }
    return out;
  },

  async reply(account: AdapterAccount, externalId: string, body: string): Promise<void> {
    const token = account.creds?.pageToken;
    if (!token) throw new PermanentPublishError("Facebook account is missing its page token — reconnect.");
    await graph(`/${externalId}/comments`, token, { method: "POST", params: { message: body } });
  },

  async fetchMetrics(account: AdapterAccount): Promise<MetricPoint[]> {
    const pageId = account.externalId;
    const token = account.creds?.pageToken;
    if (!pageId || !token) return [];
    const res = await graph(`/${pageId}`, token, { params: { fields: "fan_count,followers_count" } });
    return [{ kind: "followers", value: Number(res.followers_count ?? res.fan_count ?? 0) }];
  },
};

// ---- Instagram Business ----

export const instagramLiveAdapter: SocialAdapter = {
  network: "instagram",

  capabilities(): Capabilities {
    return {
      publish: true,
      schedule: true,
      inbox: { comments: true, mentions: false, dms: false },
      analytics: true,
      notes: [
        "Live Graph API. Business/Creator account linked to a Facebook Page.",
        "Posts require media (an image URL) — no text-only posts.",
        "Inbox = comments. IG DMs aren't synced yet (also need the instagram_manage_messages review scope).",
      ],
      limits: { maxChars: 2200, maxMedia: 10 },
    };
  },

  async connect(_input: ConnectInput): Promise<ConnectResult> {
    throw new Error("Connect Instagram through the Meta OAuth flow, not the credential form.");
  },

  async publish(account: AdapterAccount, draft: Draft): Promise<PublishResult> {
    const igUserId = account.externalId;
    const token = account.creds?.pageToken;
    if (!igUserId || !token) throw new PermanentPublishError("Instagram account is missing its token — reconnect.");
    const imageUrl = draft.extra?.instagram?.imageUrl;
    if (!imageUrl) throw new PermanentPublishError("Instagram posts require an image URL (no text-only posts).");

    // Two-step publish: create a media container, then publish it.
    const container = await graph(`/${igUserId}/media`, token, {
      method: "POST",
      params: { image_url: imageUrl, caption: draft.body },
    });
    const creationId = String(container.id ?? "");
    const published = await graph(`/${igUserId}/media_publish`, token, {
      method: "POST",
      params: { creation_id: creationId },
    });
    const id = String(published.id ?? "");
    return { externalPostId: id, permalink: `https://instagram.com/` };
  },

  async fetchInbox(account: AdapterAccount): Promise<InboxMessage[]> {
    const igUserId = account.externalId;
    const token = account.creds?.pageToken;
    if (!igUserId || !token) return [];
    const res = await graph(`/${igUserId}/media`, token, {
      params: { fields: "caption,comments{from,text,timestamp}", limit: "10" },
    });
    const out: InboxMessage[] = [];
    for (const media of (res.data as { comments?: { data?: Record<string, unknown>[] } }[]) ?? []) {
      for (const c of media.comments?.data ?? []) {
        out.push({
          externalId: String(c.id),
          kind: "comment",
          author: String((c.from as { username?: string } | undefined)?.username ?? "unknown"),
          body: String(c.text ?? ""),
          createdAt: new Date(String(c.timestamp ?? Date.now())),
        });
      }
    }
    return out;
  },

  async reply(account: AdapterAccount, externalId: string, body: string): Promise<void> {
    const token = account.creds?.pageToken;
    if (!token) throw new PermanentPublishError("Instagram account is missing its token — reconnect.");
    await graph(`/${externalId}/replies`, token, { method: "POST", params: { message: body } });
  },

  async fetchMetrics(account: AdapterAccount): Promise<MetricPoint[]> {
    const igUserId = account.externalId;
    const token = account.creds?.pageToken;
    if (!igUserId || !token) return [];
    const res = await graph(`/${igUserId}`, token, { params: { fields: "followers_count,media_count" } });
    return [
      { kind: "followers", value: Number(res.followers_count ?? 0) },
      { kind: "posts", value: Number(res.media_count ?? 0) },
    ];
  },
};

// ---- OAuth helpers (used by the callback route) ----

export interface MetaConnectedAccount {
  network: "facebook" | "instagram";
  externalId: string;
  displayName: string;
  handle: string;
  pageToken: string;
}

// Exchange a short-lived user token for a long-lived one.
export async function exchangeLongLivedUserToken(shortToken: string): Promise<string> {
  const res = await graph("/oauth/access_token", shortToken, {
    params: {
      grant_type: "fb_exchange_token",
      client_id: process.env.FACEBOOK_APP_ID ?? "",
      client_secret: process.env.FACEBOOK_APP_SECRET ?? "",
      fb_exchange_token: shortToken,
    },
  });
  return String(res.access_token ?? shortToken);
}

// From a long-lived user token, enumerate manageable Pages and any linked IG
// Business accounts, returning one connectable account per Page / IG.
export async function discoverMetaAccounts(userToken: string): Promise<MetaConnectedAccount[]> {
  const pagesRes = await graph("/me/accounts", userToken, {
    params: { fields: "id,name,access_token,instagram_business_account{id,username}" },
  });
  const out: MetaConnectedAccount[] = [];
  for (const page of (pagesRes.data as Record<string, unknown>[]) ?? []) {
    const pageId = String(page.id);
    const pageToken = String(page.access_token ?? "");
    const name = String(page.name ?? pageId);
    if (pageToken) {
      out.push({ network: "facebook", externalId: pageId, displayName: name, handle: name, pageToken });
    }
    const ig = page.instagram_business_account as { id?: string; username?: string } | undefined;
    if (ig?.id) {
      out.push({
        network: "instagram",
        externalId: ig.id,
        displayName: ig.username ? `@${ig.username}` : ig.id,
        handle: ig.username ?? ig.id,
        pageToken, // IG operations use the linked Page's token
      });
    }
  }
  return out;
}
