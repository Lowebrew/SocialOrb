// YouTube adapter — REAL implementation over the YouTube Data API v3.
// Active only when YouTube OAuth env is configured (isYouTubeConfigured);
// otherwise the registry uses the stub.
//
// Publishing = uploading a VIDEO: the post's video URL is downloaded and sent via a
// resumable videos.insert upload; the post body becomes the description and
// Draft.extra.youtube carries { videoUrl, title, privacy }. Inbox = comment threads
// on the channel's videos (replies via comments.insert). Analytics = channel
// statistics. Auth: Google OAuth with offline access; the refresh token is stable,
// so a fresh access token is minted per use (like Reddit).

import type { Capabilities, ConnectInput, Draft, InboxMessage, MetricPoint, PostEngagement, PublishResult } from "@/lib/shared/types";
import type { AdapterAccount, ConnectResult, SocialAdapter } from "./types";
import { PermanentPublishError } from "./types";
import { downloadVideo } from "./video";

const API = "https://www.googleapis.com/youtube/v3";
const UPLOAD_URL = "https://www.googleapis.com/upload/youtube/v3/videos";
export const GOOGLE_AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth";
export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
export const YOUTUBE_SCOPES = [
  "https://www.googleapis.com/auth/youtube.upload",
  "https://www.googleapis.com/auth/youtube.force-ssl", // read channel + comments, post replies
].join(" ");

const PRIVACY = ["public", "unlisted", "private"] as const;

export function isYouTubeConfigured(): boolean {
  return Boolean(process.env.YOUTUBE_CLIENT_ID && process.env.YOUTUBE_CLIENT_SECRET);
}

async function errorDetail(res: Response): Promise<string> {
  const text = await res.text();
  try {
    return (JSON.parse(text) as { error?: { message?: string } }).error?.message ?? text;
  } catch {
    return text;
  }
}

export async function googleTokenRequest(params: Record<string, string>): Promise<{
  access_token: string;
  refresh_token?: string;
}> {
  const res = await fetch(GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: process.env.YOUTUBE_CLIENT_ID ?? "",
      client_secret: process.env.YOUTUBE_CLIENT_SECRET ?? "",
      ...params,
    }),
  });
  const json = (await res.json()) as { access_token?: string; refresh_token?: string; error_description?: string; error?: string };
  if (!res.ok || !json.access_token) {
    throw new Error(`Google token request failed (${res.status}): ${json.error_description ?? json.error ?? ""}`);
  }
  return { access_token: json.access_token, refresh_token: json.refresh_token };
}

async function tokenFor(account: AdapterAccount): Promise<string> {
  const refresh = account.creds?.refreshToken;
  if (!refresh) throw new PermanentPublishError("YouTube account is missing its refresh token — reconnect it on the Accounts page.");
  return (await googleTokenRequest({ grant_type: "refresh_token", refresh_token: refresh })).access_token;
}

async function api<T>(token: string, path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const res = await fetch(`${API}${path}`, {
    method: init.method ?? "GET",
    headers: {
      Authorization: `Bearer ${token}`,
      ...(init.body ? { "Content-Type": "application/json" } : {}),
    },
    body: init.body ? JSON.stringify(init.body) : undefined,
  });
  if (!res.ok) throw new Error(`YouTube API ${path.split("?")[0]} failed (${res.status}): ${await errorDetail(res)}`);
  return res.json() as Promise<T>;
}

export async function fetchOwnChannel(token: string): Promise<{ id: string; title: string; handle: string } | null> {
  const json = await api<{ items?: { id: string; snippet: { title: string; customUrl?: string } }[] }>(
    token,
    "/channels?part=snippet&mine=true",
  );
  const ch = json.items?.[0];
  if (!ch) return null;
  return { id: ch.id, title: ch.snippet.title, handle: (ch.snippet.customUrl ?? ch.id).replace(/^@/, "") };
}

function channelId(account: AdapterAccount): string {
  if (!account.externalId) throw new Error("YouTube account has no channel id — reconnect it on the Accounts page.");
  return account.externalId;
}

const stripAngles = (s: string) => s.replace(/[<>]/g, "");

export const youtubeLiveAdapter: SocialAdapter = {
  network: "youtube",

  capabilities(): Capabilities {
    return {
      publish: true,
      schedule: true,
      inbox: { comments: true, mentions: false, dms: false },
      analytics: true,
      notes: [
        "Live: publishing uploads the post's video URL (Data API videos.insert). Video only.",
        "Unverified Google API projects can only upload PRIVATE videos until they pass YouTube's API audit.",
        "Each upload costs 1,600 of the default 10,000 daily quota units (~6 uploads/day).",
        "Inbox = comments on your videos. No DMs on YouTube.",
      ],
      limits: { maxChars: 5000, maxMedia: 0 }, // video comes from the video URL; images unused
    };
  },

  async connect(_input: ConnectInput): Promise<ConnectResult> {
    throw new Error("Connect YouTube through the Google OAuth flow, not the credential form.");
  },

  async publish(account: AdapterAccount, draft: Draft): Promise<PublishResult> {
    const opts = draft.extra?.youtube ?? {};
    if (!opts.videoUrl) throw new PermanentPublishError("YouTube needs a video URL — it can't publish text-only posts.");

    const video = await downloadVideo(opts.videoUrl);
    const token = await tokenFor(account);
    const title = stripAngles(opts.title || draft.body.split("\n")[0]).trim().slice(0, 100) || "Untitled";
    const privacyStatus = (PRIVACY as readonly string[]).includes(opts.privacy) ? opts.privacy : "public";

    // 1. Open a resumable upload session with the video metadata.
    const init = await fetch(`${UPLOAD_URL}?uploadType=resumable&part=snippet,status`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json; charset=UTF-8",
        "X-Upload-Content-Length": String(video.size),
        "X-Upload-Content-Type": video.mime,
      },
      body: JSON.stringify({
        snippet: { title, description: stripAngles(draft.body), categoryId: "22" },
        status: { privacyStatus, selfDeclaredMadeForKids: false },
      }),
    });
    if (!init.ok) throw new Error(`YouTube upload init failed (${init.status}): ${await errorDetail(init)}`);
    const session = init.headers.get("location");
    if (!session) throw new Error("YouTube didn't return an upload session URL.");

    // 2. Send the bytes.
    const up = await fetch(session, {
      method: "PUT",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": video.mime },
      body: video.bytes,
    });
    if (!up.ok) throw new Error(`YouTube upload failed (${up.status}): ${await errorDetail(up)}`);
    const json = (await up.json()) as { id?: string };
    if (!json.id) throw new Error("YouTube upload finished without a video id.");
    return { externalPostId: json.id, permalink: `https://www.youtube.com/watch?v=${json.id}` };
  },

  async fetchInbox(account: AdapterAccount): Promise<InboxMessage[]> {
    const channel = channelId(account);
    const token = await tokenFor(account);
    const json = await api<{
      items?: {
        snippet: {
          videoId?: string;
          topLevelComment: {
            id: string;
            snippet: {
              authorDisplayName: string;
              authorChannelId?: { value?: string };
              textOriginal?: string;
              textDisplay?: string;
              publishedAt: string;
            };
          };
        };
      }[];
    }>(token, `/commentThreads?part=snippet&allThreadsRelatedToChannelId=${encodeURIComponent(channel)}&maxResults=50&order=time`);

    return (json.items ?? [])
      .filter((t) => t.snippet.topLevelComment.snippet.authorChannelId?.value !== channel) // skip our own
      .map((t) => {
        const c = t.snippet.topLevelComment;
        const who = c.snippet.authorChannelId?.value ?? c.snippet.authorDisplayName;
        return {
          externalId: c.id,
          threadKey: t.snippet.videoId ? `post:${t.snippet.videoId}:${who}` : undefined,
          kind: "comment" as const,
          author: c.snippet.authorDisplayName.replace(/^@/, ""),
          body: c.snippet.textOriginal ?? c.snippet.textDisplay ?? "",
          permalink: t.snippet.videoId ? `https://www.youtube.com/watch?v=${t.snippet.videoId}&lc=${c.id}` : undefined,
          createdAt: new Date(c.snippet.publishedAt),
        };
      });
  },

  async reply(account: AdapterAccount, externalId: string, body: string): Promise<void> {
    if (!body.trim()) throw new Error("Reply body cannot be empty.");
    const token = await tokenFor(account);
    await api(token, "/comments?part=snippet", {
      method: "POST",
      body: { snippet: { parentId: externalId, textOriginal: body } },
    });
  },

  async fetchMetrics(account: AdapterAccount): Promise<MetricPoint[]> {
    const token = await tokenFor(account);
    const json = await api<{
      items?: { statistics: { subscriberCount?: string; hiddenSubscriberCount?: boolean; videoCount?: string } }[];
    }>(token, `/channels?part=statistics&id=${encodeURIComponent(channelId(account))}`);
    const stats = json.items?.[0]?.statistics;
    if (!stats) return [];
    const points: MetricPoint[] = [];
    if (!stats.hiddenSubscriberCount && stats.subscriberCount != null) {
      points.push({ kind: "followers", value: Number(stats.subscriberCount) });
    }
    if (stats.videoCount != null) points.push({ kind: "posts", value: Number(stats.videoCount) });
    return points;
  },

  // Views / likes / comments per video (videos.list takes up to 50 ids).
  async fetchPostMetrics(account: AdapterAccount, ids: string[]): Promise<Record<string, PostEngagement>> {
    const token = await tokenFor(account);
    const num = (v?: string) => (v == null ? undefined : Number(v));
    const out: Record<string, PostEngagement> = {};
    for (let i = 0; i < ids.length; i += 50) {
      const json = await api<{ items?: { id: string; statistics: { viewCount?: string; likeCount?: string; commentCount?: string } }[] }>(
        token,
        `/videos?part=statistics&id=${ids.slice(i, i + 50).map(encodeURIComponent).join(",")}`,
      );
      for (const v of json.items ?? []) {
        out[v.id] = { views: num(v.statistics.viewCount), likes: num(v.statistics.likeCount), replies: num(v.statistics.commentCount) };
      }
    }
    return out;
  },
};
