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
  PostEngagement,
  PublishResult,
} from "@/lib/shared/types";
import type { AdapterAccount, ConnectResult, SocialAdapter } from "./types";
import { InboxPartialError, PermanentPublishError } from "./types";
import { publicMediaUrl, readMediaBytes } from "@/lib/media/store";

export const GRAPH = "https://graph.facebook.com/v25.0";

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
  "instagram_manage_insights", // per-post views
].join(",");

// One lifetime insight value for a post/media, or null if unavailable (no permission,
// metric not offered for this object, or the object is gone).
async function insightValue(id: string, metric: string, token: string): Promise<number | null> {
  try {
    const res = await graph(`/${id}/insights`, token, { params: { metric } });
    const row = (res.data as { name?: string; values?: { value?: unknown }[]; total_value?: { value?: unknown } }[] | undefined)?.find(
      (r) => r.name === metric,
    );
    const v = Number(row?.total_value?.value ?? row?.values?.[0]?.value);
    return Number.isFinite(v) ? v : null;
  } catch {
    return null;
  }
}

// Multipart upload (e.g. a photo's bytes as `source`).
async function graphUpload(path: string, token: string, form: FormData): Promise<Record<string, unknown>> {
  const url = new URL(`${GRAPH}${path}`);
  url.searchParams.set("access_token", token);
  const res = await fetch(url, { method: "POST", body: form });
  const json = (await res.json()) as Record<string, unknown>;
  if (!res.ok) {
    const err = (json.error as { message?: string } | undefined)?.message ?? JSON.stringify(json);
    throw new Error(`Graph API ${path} failed (${res.status}): ${err}`);
  }
  return json;
}

async function photoForm(assetId: string, extra: Record<string, string>): Promise<FormData> {
  const form = new FormData();
  form.set("source", new Blob([await readMediaBytes(assetId)], { type: "image/jpeg" }), `${assetId}.jpg`);
  for (const [k, v] of Object.entries(extra)) form.set(k, v);
  return form;
}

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

// ---- Direct messages (Messenger and Instagram) ----
// Both use the Page token: /me/conversations?platform=messenger|instagram to read,
// /me/messages to reply. They need pages_messaging / instagram_manage_messages,
// which Meta grants through App Review; until then comments still sync and the
// account shows how to enable DMs. Inbox ids: "<prefix>:<senderId>:<messageId>"
// (the sender is who a reply goes to), threads: "<prefix>:<conversationId>".
type DmPlatform = "messenger" | "instagram";
const DM_PREFIX: Record<DmPlatform, string> = { messenger: "msgr", instagram: "igdm" };
const DM_LOOKBACK_MS = 7 * 24 * 3600_000;

export function parseMetaDmId(externalId: string): { prefix: string; senderId: string; messageId: string } | null {
  const m = externalId.match(/^(msgr|igdm):([^:]+):(.+)$/);
  return m ? { prefix: m[1], senderId: m[2], messageId: m[3] } : null;
}

const isPermissionError = (err: unknown) =>
  /\(#(10|200|230|299|3)\)|permission|not authorized|requires .*messag/i.test((err as Error)?.message ?? "");

async function fetchMetaDms(token: string, platform: DmPlatform, selfId: string, now = Date.now()): Promise<InboxMessage[]> {
  const res = await graph("/me/conversations", token, {
    params: { platform, fields: "id,updated_time,messages.limit(20){id,message,from,created_time}", limit: "20" },
  });
  const prefix = DM_PREFIX[platform];
  const out: InboxMessage[] = [];
  type Msg = { id?: string; message?: string; created_time?: string; from?: { id?: string; name?: string; username?: string } };
  for (const conv of (res.data as { id?: string; updated_time?: string; messages?: { data?: Msg[] } }[]) ?? []) {
    if (!conv.id || (conv.updated_time && Date.parse(conv.updated_time) < now - DM_LOOKBACK_MS)) continue;
    for (const m of conv.messages?.data ?? []) {
      const sender = m.from?.id;
      if (!m.id || !sender || sender === selfId) continue; // our own messages
      const at = m.created_time ? Date.parse(m.created_time) : now;
      if (at < now - DM_LOOKBACK_MS) continue;
      out.push({
        externalId: `${prefix}:${sender}:${m.id}`,
        threadKey: `${prefix}:${conv.id}`,
        kind: "dm",
        author: m.from?.username ?? m.from?.name ?? sender,
        body: m.message?.trim() ? m.message : "(attachment)",
        createdAt: new Date(at),
      });
    }
  }
  return out;
}

// Comments plus DMs; a DM permission problem keeps the comments and explains the fix.
async function withDms(comments: InboxMessage[], token: string, platform: DmPlatform, selfId: string): Promise<InboxMessage[]> {
  try {
    return [...comments, ...(await fetchMetaDms(token, platform, selfId))];
  } catch (err) {
    const what = platform === "messenger" ? "Messenger DMs" : "Instagram DMs";
    const scope = platform === "messenger" ? "pages_messaging" : "instagram_manage_messages";
    const msg = isPermissionError(err)
      ? `${what} aren't available yet: Meta must approve the ${scope} permission for this app (App Review), then reconnect. Comments still sync.`
      : `${what} couldn't be read: ${(err as Error)?.message ?? err}`;
    throw new InboxPartialError(msg, comments);
  }
}

// Reply in a DM conversation. Meta allows normal replies within 24 hours of the
// customer's last message; after that we try the HUMAN_AGENT tag (7 days, if Meta
// granted it), and otherwise explain.
async function sendMetaDm(token: string, recipientId: string, text: string): Promise<void> {
  const send = (extra: Record<string, string>) =>
    graph("/me/messages", token, {
      method: "POST",
      params: { recipient: JSON.stringify({ id: recipientId }), message: JSON.stringify({ text }), ...extra },
    });
  try {
    await send({ messaging_type: "RESPONSE" });
  } catch (err) {
    if (!/outside of (the )?allowed window|2018278|24.?hour/i.test((err as Error)?.message ?? "")) throw err;
    try {
      await send({ messaging_type: "MESSAGE_TAG", tag: "HUMAN_AGENT" });
    } catch {
      throw new Error(
        "Meta only allows replies within 24 hours of the customer's last message (7 days with the Human Agent permission). Reply from Meta Business Suite instead.",
      );
    }
  }
}

export const facebookLiveAdapter: SocialAdapter = {
  network: "facebook",

  capabilities(): Capabilities {
    return {
      publish: true,
      schedule: true,
      inbox: { comments: true, mentions: false, dms: true },
      analytics: true,
      notes: [
        "Live Graph API. Pages only (not personal profiles).",
        "Inbox = comments and Messenger DMs (DMs need Meta to approve pages_messaging). Replies to DMs within 24 h of the last message.",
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

    let id: string;
    if (draft.media.length === 0) {
      const res = await graph(`/${pageId}/feed`, token, { method: "POST", params: { message: draft.body } });
      id = String(res.id ?? "");
    } else if (draft.media.length === 1) {
      // Single photo post: upload the bytes with the caption.
      const res = await graphUpload(`/${pageId}/photos`, token, await photoForm(draft.media[0].assetId, { caption: draft.body }));
      id = String(res.post_id ?? res.id ?? "");
    } else {
      // Multi-photo post: upload each photo unpublished, then attach them to one feed post.
      const params: Record<string, string> = { message: draft.body };
      for (const [i, m] of draft.media.slice(0, 10).entries()) {
        const photo = await graphUpload(`/${pageId}/photos`, token, await photoForm(m.assetId, { published: "false" }));
        params[`attached_media[${i}]`] = JSON.stringify({ media_fbid: String(photo.id) });
      }
      const res = await graph(`/${pageId}/feed`, token, { method: "POST", params });
      id = String(res.id ?? "");
    }
    return { externalPostId: id, permalink: `https://facebook.com/${id}` };
  },

  async fetchInbox(account: AdapterAccount): Promise<InboxMessage[]> {
    const pageId = account.externalId;
    const token = account.creds?.pageToken;
    if (!pageId || !token) return [];
    // Comments on the page's recent posts, then Messenger DMs.
    const res = await graph(`/${pageId}/feed`, token, {
      params: { fields: "message,comments{from,message,created_time,permalink_url}", limit: "10" },
    });
    const out: InboxMessage[] = [];
    for (const post of (res.data as { id?: string; comments?: { data?: Record<string, unknown>[] } }[]) ?? []) {
      for (const c of post.comments?.data ?? []) {
        const from = c.from as { id?: string; name?: string } | undefined;
        out.push({
          externalId: String(c.id),
          threadKey: post.id ? `post:${post.id}:${from?.id ?? from?.name ?? ""}` : undefined,
          kind: "comment",
          author: String(from?.name ?? "unknown"),
          body: String(c.message ?? ""),
          permalink: c.permalink_url ? String(c.permalink_url) : undefined,
          createdAt: new Date(String(c.created_time ?? Date.now())),
        });
      }
    }
    return withDms(out, token, "messenger", pageId);
  },

  async reply(account: AdapterAccount, externalId: string, body: string): Promise<void> {
    const token = account.creds?.pageToken;
    if (!token) throw new PermanentPublishError("Facebook account is missing its page token — reconnect.");
    const dm = parseMetaDmId(externalId);
    if (dm) return sendMetaDm(token, dm.senderId, body);
    await graph(`/${externalId}/comments`, token, { method: "POST", params: { message: body } });
  },

  async fetchMetrics(account: AdapterAccount): Promise<MetricPoint[]> {
    const pageId = account.externalId;
    const token = account.creds?.pageToken;
    if (!pageId || !token) return [];
    const res = await graph(`/${pageId}`, token, { params: { fields: "fan_count,followers_count" } });
    return [{ kind: "followers", value: Number(res.followers_count ?? res.fan_count ?? 0) }];
  },

  // Reactions / comments / shares per Page post (one Graph call each; deleted posts are skipped).
  async fetchPostMetrics(account: AdapterAccount, ids: string[]): Promise<Record<string, PostEngagement>> {
    const token = account.creds?.pageToken;
    if (!token) return {};
    const out: Record<string, PostEngagement> = {};
    for (const id of ids) {
      try {
        const p = await graph(`/${id}`, token, {
          params: { fields: "reactions.summary(total_count).limit(0),comments.summary(total_count).limit(0),shares" },
        });
        const total = (k: string) => Number((p[k] as { summary?: { total_count?: number } } | undefined)?.summary?.total_count ?? 0);
        out[id] = { likes: total("reactions"), replies: total("comments"), reposts: Number((p.shares as { count?: number } | undefined)?.count ?? 0) };
      } catch {
        continue; // gone or not readable — leave it out
      }
      // Views (Meta replaced post impressions with post_media_view in Nov 2025). Separate
      // call so a missing insights permission doesn't cost us the engagement counts.
      const views = await insightValue(id, "post_media_view", token);
      if (views !== null) out[id].views = views;
    }
    return out;
  },
};

// ---- Instagram Business ----

export const instagramLiveAdapter: SocialAdapter = {
  network: "instagram",

  capabilities(): Capabilities {
    return {
      publish: true,
      schedule: true,
      inbox: { comments: true, mentions: false, dms: true },
      analytics: true,
      notes: [
        "Live Graph API. Business/Creator account linked to a Facebook Page.",
        "Posts require media (an image URL) — no text-only posts.",
        "Inbox = comments and DMs (DMs need Meta to approve instagram_manage_messages). Replies to DMs within 24 h of the last message.",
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
    // Instagram fetches images from a public URL. Uploaded images are served from
    // this app (needs PUBLIC_BASE_URL); a legacy pasted image URL is used as-is.
    let urls: string[];
    if (draft.media.length) {
      urls = draft.media.slice(0, 10).map((m) => {
        const url = publicMediaUrl(m.assetId);
        if (!url) {
          throw new PermanentPublishError(
            "Instagram fetches images from this server — set PUBLIC_BASE_URL to the address it's reachable at from the internet.",
          );
        }
        return url;
      });
    } else if (draft.extra?.instagram?.imageUrl) {
      urls = [draft.extra.instagram.imageUrl];
    } else {
      throw new PermanentPublishError("Instagram posts require an image (no text-only posts).");
    }

    // Create a media container (a carousel for several images), then publish it.
    let container: Record<string, unknown>;
    if (urls.length === 1) {
      container = await graph(`/${igUserId}/media`, token, {
        method: "POST",
        params: { image_url: urls[0], caption: draft.body },
      });
    } else {
      const children: string[] = [];
      for (const url of urls) {
        const child = await graph(`/${igUserId}/media`, token, {
          method: "POST",
          params: { image_url: url, is_carousel_item: "true" },
        });
        children.push(String(child.id));
      }
      container = await graph(`/${igUserId}/media`, token, {
        method: "POST",
        params: { media_type: "CAROUSEL", children: children.join(","), caption: draft.body },
      });
    }
    const creationId = String(container.id ?? "");
    const published = await graph(`/${igUserId}/media_publish`, token, {
      method: "POST",
      params: { creation_id: creationId },
    });
    const id = String(published.id ?? "");
    let permalink = "https://instagram.com/";
    try {
      const info = await graph(`/${id}`, token, { params: { fields: "permalink" } });
      if (info.permalink) permalink = String(info.permalink);
    } catch {
      // The post is live; a missing permalink isn't worth failing over.
    }
    return { externalPostId: id, permalink };
  },

  async fetchInbox(account: AdapterAccount): Promise<InboxMessage[]> {
    const igUserId = account.externalId;
    const token = account.creds?.pageToken;
    if (!igUserId || !token) return [];
    const res = await graph(`/${igUserId}/media`, token, {
      params: { fields: "caption,comments{from,text,timestamp}", limit: "10" },
    });
    const out: InboxMessage[] = [];
    for (const media of (res.data as { id?: string; comments?: { data?: Record<string, unknown>[] } }[]) ?? []) {
      for (const c of media.comments?.data ?? []) {
        const from = c.from as { id?: string; username?: string } | undefined;
        out.push({
          externalId: String(c.id),
          threadKey: media.id ? `post:${media.id}:${from?.id ?? from?.username ?? ""}` : undefined,
          kind: "comment",
          author: String(from?.username ?? "unknown"),
          body: String(c.text ?? ""),
          createdAt: new Date(String(c.timestamp ?? Date.now())),
        });
      }
    }
    return withDms(out, token, "instagram", igUserId);
  },

  async reply(account: AdapterAccount, externalId: string, body: string): Promise<void> {
    const token = account.creds?.pageToken;
    if (!token) throw new PermanentPublishError("Instagram account is missing its token — reconnect.");
    const dm = parseMetaDmId(externalId);
    if (dm) return sendMetaDm(token, dm.senderId, body);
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

  // Likes / comments per IG media (one Graph call each; deleted media are skipped).
  async fetchPostMetrics(account: AdapterAccount, ids: string[]): Promise<Record<string, PostEngagement>> {
    const token = account.creds?.pageToken;
    if (!token) return {};
    const out: Record<string, PostEngagement> = {};
    for (const id of ids) {
      try {
        const m = await graph(`/${id}`, token, { params: { fields: "like_count,comments_count" } });
        out[id] = { likes: Number(m.like_count ?? 0), replies: Number(m.comments_count ?? 0) };
      } catch {
        continue; // gone or not readable — leave it out
      }
      // Views (replaced impressions for media since July 2024; needs instagram_manage_insights).
      const views = await insightValue(id, "views", token);
      if (views !== null) out[id].views = views;
    }
    return out;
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
