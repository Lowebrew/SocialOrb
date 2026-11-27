// Reddit adapter — REAL implementation over the Reddit OAuth API.
// Active only when Reddit OAuth env vars are configured (see isRedditConfigured);
// otherwise the registry falls back to the stub so the app still runs.
//
// Reddit differs from the other networks: posts require a target SUBREDDIT and a
// TITLE. Those arrive via Draft.extra.reddit ({ subreddit, title }). Auth is the
// OAuth2 authorization-code flow with a permanent refresh token; the OAuth callback
// route creates the account, so connect() here is unused.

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

const OAUTH_BASE = "https://oauth.reddit.com";
const WWW_BASE = "https://www.reddit.com";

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

// Exchange a permanent refresh token for a fresh access token on each use.
// (Refresh tokens from duration=permanent don't expire; caching the access token
// is a later optimization.)
async function accessTokenFromRefresh(refreshToken: string): Promise<string> {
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
  const json = (await res.json()) as { access_token?: string; error?: string };
  if (!json.access_token) throw new Error(`Reddit token refresh returned no access token: ${json.error ?? ""}`);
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
  init: { method?: string; body?: URLSearchParams } = {},
): Promise<unknown> {
  const res = await fetch(`${OAUTH_BASE}${path}`, {
    method: init.method ?? "GET",
    headers: {
      Authorization: `Bearer ${token}`,
      "User-Agent": redditUserAgent(),
      ...(init.body ? { "Content-Type": "application/x-www-form-urlencoded" } : {}),
    },
    body: init.body,
  });
  if (!res.ok) throw new Error(`Reddit API ${path} failed (${res.status}): ${await res.text()}`);
  return res.json();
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
        "Text posts only for now — attached images aren't sent to Reddit yet.",
      ],
      limits: { maxChars: 40000, maxMedia: 0 },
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

    const token = await tokenFor(account);
    const json = (await api(token, "/api/submit", {
      method: "POST",
      body: new URLSearchParams({
        api_type: "json",
        sr: subreddit,
        kind: "self",
        title,
        text: draft.body,
        resubmit: "true",
      }),
    })) as { json?: { errors?: unknown[]; data?: { name?: string; url?: string } } };

    const errors = json.json?.errors ?? [];
    if (errors.length) throw new Error(`Reddit submit error: ${JSON.stringify(errors)}`);
    const data = json.json?.data;
    return { externalPostId: data?.name ?? "", permalink: data?.url };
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
      out.push({
        externalId: String(d.name ?? d.id ?? ""),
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
