// Reddit adapter — REAL implementation over the Reddit OAuth API.
// Active only when Reddit OAuth env vars are configured (see isRedditConfigured);
// otherwise the registry falls back to the stub so the app still runs.
//
// Reddit differs from the other networks: posts require a target SUBREDDIT and a
// TITLE. Those arrive via Draft.extra.reddit ({ subreddit, title }). Auth is the
// OAuth2 authorization-code flow with a permanent refresh token; the OAuth callback
// route creates the account, so connect() here is unused.
//
// Images (Reddit's undocumented-but-stable media flow, as used by PRAW): each image
// gets an upload lease from /api/media/asset.json and is POSTed to the lease's S3
// bucket. One image becomes an image post (/api/submit kind=image), whose post id
// only arrives over a websocket once Reddit has processed the image; several become
// a gallery (/api/submit_gallery_post.json), which returns the post directly.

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
import { PermanentPublishError } from "./types";
import { readMediaBytes } from "@/lib/media/store";
import { fitJpegWithin } from "@/lib/media/image";

const OAUTH_BASE = "https://oauth.reddit.com";
const WWW_BASE = "https://www.reddit.com";
export const REDDIT_MAX_IMAGES = 20; // gallery limit
const REDDIT_IMAGE_MAX_BYTES = 20 * 1024 * 1024;
const WEBSOCKET_TIMEOUT_MS = 60_000;

export function isRedditConfigured(): boolean {
  return Boolean(process.env.REDDIT_CLIENT_ID && process.env.REDDIT_CLIENT_SECRET);
}

export function redditUserAgent(): string {
  return process.env.REDDIT_USER_AGENT || "web:socialtroll:v0.1 (by /u/socialtroll)";
}

function basicAuth(): string {
  const id = process.env.REDDIT_CLIENT_ID ?? "";
  const secret = process.env.REDDIT_CLIENT_SECRET ?? "";
  return "Basic " + Buffer.from(`${id}:${secret}`).toString("base64");
}

// --- Rate limiting -------------------------------------------------------------
// Reddit allows ~100 requests/minute per OAuth app and reports the budget on every
// response (X-Ratelimit-Remaining / -Reset in seconds). The budget is per app, so
// one shared tracker covers every connected Reddit account in this process. When
// it runs out we wait for the window to reset if that's short; otherwise we fail
// fast with a transient error, which publishing retries automatically and sync
// simply tries again next cycle.
const MAX_INLINE_WAIT_MS = 15_000;
const rate = { remaining: Infinity, resetAt: 0 };

function noteRateLimit(res: Response): void {
  const remaining = Number(res.headers.get("x-ratelimit-remaining"));
  const reset = Number(res.headers.get("x-ratelimit-reset"));
  if (Number.isFinite(remaining) && res.headers.has("x-ratelimit-remaining")) rate.remaining = remaining;
  if (Number.isFinite(reset) && res.headers.has("x-ratelimit-reset")) rate.resetAt = Date.now() + reset * 1000;
}

async function waitForRateLimit(): Promise<void> {
  const wait = rate.resetAt - Date.now();
  if (rate.remaining >= 1 || wait <= 0) return;
  if (wait > MAX_INLINE_WAIT_MS) {
    throw new Error(`Reddit rate limit reached — try again in ${Math.ceil(wait / 1000)}s.`);
  }
  await new Promise((r) => setTimeout(r, wait));
  rate.remaining = Infinity; // new window
}

export function resetRedditStateForTests(): void {
  rate.remaining = Infinity;
  rate.resetAt = 0;
  tokens.clear();
}

// Access tokens last about a day; cache them per refresh token (minus a margin)
// instead of spending a token exchange on every call.
const tokens = new Map<string, { token: string; expiresAt: number }>();

async function accessTokenFromRefresh(refreshToken: string): Promise<string> {
  const cached = tokens.get(refreshToken);
  if (cached && cached.expiresAt > Date.now()) return cached.token;
  const res = await fetch(`${WWW_BASE}/api/v1/access_token`, {
    method: "POST",
    headers: {
      Authorization: basicAuth(),
      "Content-Type": "application/x-www-form-urlencoded",
      "User-Agent": redditUserAgent(),
    },
    body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: refreshToken }),
  });
  if (!res.ok) throw new Error(`Reddit token refresh failed (${res.status}): ${await res.text()}`);
  const json = (await res.json()) as { access_token?: string; expires_in?: number; error?: string };
  if (!json.access_token) throw new Error(`Reddit token refresh returned no access token: ${json.error ?? ""}`);
  const ttlS = Number(json.expires_in) || 3600;
  tokens.set(refreshToken, { token: json.access_token, expiresAt: Date.now() + Math.max(60, ttlS - 300) * 1000 });
  return json.access_token;
}

async function tokenFor(account: AdapterAccount): Promise<string> {
  const refresh = account.creds?.refreshToken;
  if (!refresh) throw new PermanentPublishError("Reddit account is missing its refresh token — reconnect via OAuth.");
  return accessTokenFromRefresh(refresh);
}

async function api(
  token: string,
  path: string,
  init: { method?: string; body?: URLSearchParams; json?: unknown } = {},
): Promise<unknown> {
  await waitForRateLimit();
  const res = await fetch(`${OAUTH_BASE}${path}`, {
    method: init.method ?? "GET",
    headers: {
      Authorization: `Bearer ${token}`,
      "User-Agent": redditUserAgent(),
      ...(init.body ? { "Content-Type": "application/x-www-form-urlencoded" } : {}),
      ...(init.json !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    body: init.json !== undefined ? JSON.stringify(init.json) : init.body,
  });
  noteRateLimit(res);
  if (res.status === 429) {
    rate.remaining = 0;
    if (rate.resetAt <= Date.now()) rate.resetAt = Date.now() + 60_000;
    throw new Error(`Reddit rate limit reached (429) — try again in ${Math.ceil((rate.resetAt - Date.now()) / 1000)}s.`);
  }
  if (!res.ok) throw new Error(`Reddit API ${path} failed (${res.status}): ${await res.text()}`);
  return res.json();
}

type SubmitResponse = {
  json?: { errors?: unknown[]; data?: { id?: string; name?: string; url?: string; websocket_url?: string | null } };
};

function submitErrors(json: SubmitResponse, what: string): void {
  const errors = json.json?.errors ?? [];
  if (errors.length) throw new Error(`Reddit ${what} error: ${JSON.stringify(errors)}`);
}

// "https://www.reddit.com/r/x/comments/abc123/title/" -> "t3_abc123"
export function fullnameFromPermalink(url: string | undefined): string {
  const id = url?.match(/\/comments\/([a-z0-9]+)/i)?.[1];
  return id ? `t3_${id}` : "";
}

// Upload one image; returns its S3 URL (image posts) and Reddit asset id (galleries).
async function uploadImage(token: string, assetId: string): Promise<{ url: string; mediaId: string }> {
  const img = await fitJpegWithin(await readMediaBytes(assetId), REDDIT_IMAGE_MAX_BYTES);
  const lease = (await api(token, "/api/media/asset.json", {
    method: "POST",
    body: new URLSearchParams({ filepath: `${assetId}.jpg`, mimetype: "image/jpeg" }),
  })) as { args?: { action?: string; fields?: { name: string; value: string }[] }; asset?: { asset_id?: string } };
  const action = lease.args?.action;
  const fields = lease.args?.fields ?? [];
  const mediaId = lease.asset?.asset_id;
  const key = fields.find((f) => f.name === "key")?.value;
  if (!action || !mediaId || !key) throw new Error("Reddit didn't return a usable image upload lease.");
  const uploadUrl = action.startsWith("//") ? `https:${action}` : action;

  // S3 POST policy: every lease field first, the file last.
  const form = new FormData();
  for (const f of fields) form.append(f.name, f.value);
  form.append("file", new Blob([img.bytes], { type: "image/jpeg" }), `${assetId}.jpg`);
  const res = await fetch(uploadUrl, { method: "POST", body: form });
  if (!res.ok) throw new Error(`Reddit image upload failed (${res.status}): ${(await res.text()).slice(0, 300)}`);
  return { url: `${uploadUrl}/${key}`, mediaId };
}

// Reddit reports the outcome of an image post on a one-shot websocket.
function awaitImagePost(websocketUrl: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(websocketUrl);
    const finish = (fn: () => void) => {
      clearTimeout(timer);
      ws.onmessage = ws.onerror = null;
      try {
        ws.close();
      } catch {
        // already closed
      }
      fn();
    };
    const timer = setTimeout(() => finish(() => reject(new Error("timed out"))), WEBSOCKET_TIMEOUT_MS);
    ws.onmessage = (ev) => {
      let msg: { type?: string; payload?: { redirect?: string } };
      try {
        msg = JSON.parse(String(ev.data));
      } catch {
        return;
      }
      const redirect = msg.payload?.redirect;
      if (msg.type === "success" && redirect) finish(() => resolve(redirect));
      else if (msg.type === "failed") {
        finish(() => reject(new PermanentPublishError("Reddit couldn't process the image — try a different one.")));
      }
    };
    ws.onerror = () => finish(() => reject(new Error("websocket error")));
  });
}

// Fallback when the websocket gives no answer: find the post among our newest submissions.
async function findRecentSubmission(token: string, subreddit: string, title: string): Promise<string | null> {
  const me = (await api(token, "/api/v1/me")) as { name?: string };
  if (!me.name) return null;
  const listing = (await api(token, `/user/${encodeURIComponent(me.name)}/submitted?sort=new&limit=10`)) as {
    data?: { children?: { data: { subreddit?: string; title?: string; permalink?: string; created_utc?: number } }[] };
  };
  const since = Date.now() / 1000 - 15 * 60;
  const hit = listing.data?.children?.find(
    (c) =>
      c.data.subreddit?.toLowerCase() === subreddit.toLowerCase() &&
      c.data.title === title &&
      (c.data.created_utc ?? 0) >= since,
  );
  return hit?.data.permalink ? `${WWW_BASE}${hit.data.permalink}` : null;
}

export const redditLiveAdapter: SocialAdapter = {
  network: "reddit",

  capabilities(): Capabilities {
    return {
      publish: true,
      schedule: true,
      inbox: { comments: true, mentions: true, dms: true },
      analytics: true,
      notes: [
        "Live OAuth API (rate-limited). Posts require a subreddit + title.",
        "One image makes an image post, 2–20 a gallery; the post text goes with them. The subreddit must allow images.",
      ],
      limits: { maxChars: 40000, maxMedia: REDDIT_MAX_IMAGES },
    };
  },

  // Reddit connects via the OAuth redirect flow (see /api/oauth/reddit/*), not here.
  async connect(_input: ConnectInput): Promise<ConnectResult> {
    throw new Error("Connect Reddit through the OAuth flow, not the credential form.");
  },

  async publish(account: AdapterAccount, draft: Draft): Promise<PublishResult> {
    const extra = draft.extra?.reddit ?? {};
    const subreddit = (extra.subreddit ?? "").replace(/^\/?r\//, "").trim();
    const title = (extra.title ?? "").trim();
    if (!subreddit) throw new PermanentPublishError("Reddit posts need a target subreddit.");
    if (!title) throw new PermanentPublishError("Reddit posts need a title.");

    if (draft.media.length > REDDIT_MAX_IMAGES) {
      throw new PermanentPublishError(`Reddit allows at most ${REDDIT_MAX_IMAGES} images per post.`);
    }

    const token = await tokenFor(account);
    const common = { api_type: "json", sr: subreddit, title, sendreplies: "true", resubmit: "true" };

    if (draft.media.length === 0) {
      const json = (await api(token, "/api/submit", {
        method: "POST",
        body: new URLSearchParams({ ...common, kind: "self", text: draft.body }),
      })) as SubmitResponse;
      submitErrors(json, "submit");
      const data = json.json?.data;
      return { externalPostId: data?.name ?? "", permalink: data?.url };
    }

    const uploads: { url: string; mediaId: string }[] = [];
    for (const m of draft.media) uploads.push(await uploadImage(token, m.assetId));

    if (uploads.length > 1) {
      const json = (await api(token, "/api/submit_gallery_post.json", {
        method: "POST",
        json: {
          api_type: "json",
          sr: subreddit,
          title,
          ...(draft.body ? { text: draft.body } : {}),
          items: uploads.map((u) => ({ media_id: u.mediaId, caption: "", outbound_url: "" })),
          sendreplies: true,
          nsfw: false,
          spoiler: false,
          validate_on_submit: true,
          show_error_list: true,
        },
      })) as SubmitResponse;
      submitErrors(json, "gallery submit");
      const { id, url } = json.json?.data ?? {};
      return { externalPostId: id?.startsWith("t3_") ? id : fullnameFromPermalink(url), permalink: url };
    }

    const json = (await api(token, "/api/submit", {
      method: "POST",
      body: new URLSearchParams({
        ...common,
        kind: "image",
        url: uploads[0].url,
        validate_on_submit: "true",
        ...(draft.body ? { text: draft.body } : {}),
      }),
    })) as SubmitResponse;
    submitErrors(json, "image submit");
    const wsUrl = json.json?.data?.websocket_url;
    let permalink: string | null = null;
    if (wsUrl) {
      try {
        permalink = await awaitImagePost(wsUrl);
      } catch (err) {
        if (err instanceof PermanentPublishError) throw err;
      }
    }
    permalink ??= await findRecentSubmission(token, subreddit, title).catch(() => null);
    if (!permalink) {
      // Reddit accepted the post but never confirmed it; retrying could post it twice.
      throw new PermanentPublishError(
        `Reddit accepted the image post but didn't confirm it was created — check r/${subreddit} before retrying.`,
      );
    }
    return { externalPostId: fullnameFromPermalink(permalink), permalink };
  },

  async fetchInbox(account: AdapterAccount): Promise<InboxMessage[]> {
    const token = await tokenFor(account);
    const listing = (await api(token, "/message/inbox?limit=25")) as {
      data?: { children?: { kind: string; data: Record<string, unknown> }[] };
    };
    const out: InboxMessage[] = [];
    for (const child of listing.data?.children ?? []) {
      const d = child.data;
      // t1 = comment reply, t4 = private message.
      const kind: InboxMessage["kind"] = child.kind === "t4" ? "dm" : (d.was_comment ? "comment" : "mention");
      const name = String(d.name ?? d.id ?? "");
      const postId = String(d.context ?? "").match(/\/comments\/([a-z0-9]+)/i)?.[1];
      out.push({
        externalId: name,
        threadKey:
          child.kind === "t4"
            ? `pm:${String(d.first_message_name || name)}`
            : postId
              ? `post:${postId}:${String(d.author ?? "")}`
              : undefined,
        kind,
        author: String(d.author ?? "unknown"),
        body: String(d.body ?? d.body_html ?? ""),
        permalink: d.context ? `${WWW_BASE}${String(d.context)}` : undefined,
        createdAt: new Date(Number(d.created_utc ?? Date.now() / 1000) * 1000),
      });
    }
    return out;
  },

  async reply(account: AdapterAccount, externalId: string, body: string): Promise<void> {
    const token = await tokenFor(account);
    const json = (await api(token, "/api/comment", {
      method: "POST",
      body: new URLSearchParams({ api_type: "json", thing_id: externalId, text: body }),
    })) as { json?: { errors?: unknown[] } };
    const errors = json.json?.errors ?? [];
    if (errors.length) throw new Error(`Reddit reply error: ${JSON.stringify(errors)}`);
  },

  async fetchMetrics(account: AdapterAccount): Promise<MetricPoint[]> {
    const token = await tokenFor(account);
    const me = (await api(token, "/api/v1/me")) as { link_karma?: number; comment_karma?: number };
    return [
      { kind: "engagements", value: (me.link_karma ?? 0) + (me.comment_karma ?? 0) },
      { kind: "posts", value: me.link_karma ?? 0 },
    ];
  },

  // Score (net upvotes) and comment count for our submissions (/api/info, up to 100 fullnames).
  async fetchPostMetrics(account: AdapterAccount, ids: string[]): Promise<Record<string, PostEngagement>> {
    const token = await tokenFor(account);
    const out: Record<string, PostEngagement> = {};
    for (let i = 0; i < ids.length; i += 100) {
      const listing = (await api(token, `/api/info?id=${ids.slice(i, i + 100).map(encodeURIComponent).join(",")}`)) as {
        data?: { children?: { data: { name: string; score?: number; num_comments?: number } }[] };
      };
      for (const c of listing.data?.children ?? []) {
        out[c.data.name] = { likes: c.data.score ?? 0, replies: c.data.num_comments ?? 0 };
      }
    }
    return out;
  },
};
