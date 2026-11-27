// TikTok adapter — REAL implementation over the TikTok Content Posting API (Direct
// Post) and Display API. Active only when TikTok OAuth env is configured
// (isTikTokConfigured); otherwise the registry uses the stub.
//
// Publishing = uploading a VIDEO: the post's video URL is downloaded and sent with
// a chunked FILE_UPLOAD; the post body becomes the caption. TikTok requires apps to
// query the creator's allowed privacy levels first, and UNAUDITED apps may only
// post SELF_ONLY (private) — the level comes from TIKTOK_PRIVACY_LEVEL (default
// SELF_ONLY) and must be one the creator allows. No comment/DM API exists for
// posting apps, so the inbox stays empty. Analytics = follower/video counts.
// Access tokens last ~24h and refresh tokens can rotate, so tokens are persisted
// via the token store.

import type { Capabilities, ConnectInput, Draft, InboxMessage, MetricPoint, PublishResult } from "@/lib/shared/types";
import type { AdapterAccount, ConnectResult, SocialAdapter } from "./types";
import { PermanentPublishError } from "./types";
import { getFreshAccessToken, type TokenSet } from "./token-store";
import { downloadVideo, planUploadChunks } from "./video";

const API = "https://open.tiktokapis.com/v2";
export const TIKTOK_AUTHORIZE_URL = "https://www.tiktok.com/v2/auth/authorize/";
export const TIKTOK_SCOPES = ["user.info.basic", "user.info.profile", "user.info.stats", "video.publish"].join(",");

const STATUS_POLLS = 10;
const STATUS_POLL_MS = 3000;

export function isTikTokConfigured(): boolean {
  return Boolean(process.env.TIKTOK_CLIENT_KEY && process.env.TIKTOK_CLIENT_SECRET);
}

export async function tiktokTokenRequest(params: Record<string, string>): Promise<TokenSet & { openId: string }> {
  const res = await fetch(`${API}/oauth/token/`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", "Cache-Control": "no-cache" },
    body: new URLSearchParams({
      client_key: process.env.TIKTOK_CLIENT_KEY ?? "",
      client_secret: process.env.TIKTOK_CLIENT_SECRET ?? "",
      ...params,
    }),
  });
  const json = (await res.json()) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    open_id?: string;
    error?: string;
    error_description?: string;
  };
  if (!res.ok || !json.access_token) {
    throw new Error(`TikTok token request failed (${res.status}): ${json.error_description ?? json.error ?? ""}`);
  }
  return {
    accessToken: json.access_token,
    refreshToken: json.refresh_token,
    expiresAt: String(Date.now() + (json.expires_in ?? 86_400) * 1000),
    openId: json.open_id ?? "",
  };
}

function tokenFor(account: AdapterAccount): Promise<string> {
  return getFreshAccessToken(account, (refreshToken) =>
    tiktokTokenRequest({ grant_type: "refresh_token", refresh_token: refreshToken }),
  );
}

// TikTok wraps every response as { data, error: { code, message } }; code "ok" = success.
async function api<T>(token: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${API}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { "Content-Type": "application/json; charset=UTF-8" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = (await res.json().catch(() => ({}))) as { data?: T; error?: { code?: string; message?: string } };
  if (!res.ok || (json.error?.code && json.error.code !== "ok")) {
    throw new Error(`TikTok API ${path.split("?")[0]} failed (${res.status}): ${json.error?.message || json.error?.code || ""}`);
  }
  return json.data as T;
}

export async function fetchTikTokUser(token: string): Promise<{ openId: string; username: string; displayName: string }> {
  const data = await api<{ user?: { open_id?: string; username?: string; display_name?: string } }>(
    token,
    "/user/info/?fields=open_id,username,display_name",
  );
  const u = data?.user ?? {};
  return { openId: u.open_id ?? "", username: u.username ?? "", displayName: u.display_name ?? u.username ?? "" };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export const tiktokLiveAdapter: SocialAdapter = {
  network: "tiktok",

  capabilities(): Capabilities {
    return {
      publish: true,
      schedule: true,
      inbox: { comments: false, mentions: false, dms: false },
      analytics: true,
      notes: [
        "Live: publishing uploads the post's video URL (Content Posting API, Direct Post). Video only.",
        "Until TikTok audits your app, posts are private (SELF_ONLY); set TIKTOK_PRIVACY_LEVEL once approved.",
        "No comment or DM API for posting apps — TikTok stays out of the inbox.",
      ],
      limits: { maxChars: 2200, maxMedia: 0 }, // video comes from the video URL; images unused
    };
  },

  async connect(_input: ConnectInput): Promise<ConnectResult> {
    throw new Error("Connect TikTok through the OAuth flow, not the credential form.");
  },

  async publish(account: AdapterAccount, draft: Draft): Promise<PublishResult> {
    const videoUrl = draft.extra?.tiktok?.videoUrl;
    if (!videoUrl) throw new PermanentPublishError("TikTok needs a video URL — it can't publish text-only posts.");

    const video = await downloadVideo(videoUrl);
    const token = await tokenFor(account);

    // 1. Required before posting: which privacy levels may this creator use?
    const creator = await api<{ privacy_level_options?: string[] }>(token, "/post/publish/creator_info/query/", {});
    const privacy = process.env.TIKTOK_PRIVACY_LEVEL || "SELF_ONLY";
    const allowed = creator?.privacy_level_options ?? [];
    if (!allowed.includes(privacy)) {
      throw new PermanentPublishError(`TikTok doesn't allow privacy "${privacy}" for this account (allowed: ${allowed.join(", ") || "none"}).`);
    }

    // 2. Initialise the upload.
    const { chunkSize, totalChunkCount } = planUploadChunks(video.size);
    const init = await api<{ publish_id: string; upload_url: string }>(token, "/post/publish/video/init/", {
      post_info: { title: draft.body.slice(0, 2200), privacy_level: privacy },
      source_info: { source: "FILE_UPLOAD", video_size: video.size, chunk_size: chunkSize, total_chunk_count: totalChunkCount },
    });

    // 3. Upload the chunks (the last one absorbs the remainder).
    for (let i = 0; i < totalChunkCount; i++) {
      const start = i * chunkSize;
      const end = i === totalChunkCount - 1 ? video.size : start + chunkSize;
      const res = await fetch(init.upload_url, {
        method: "PUT",
        headers: { "Content-Type": video.mime, "Content-Range": `bytes ${start}-${end - 1}/${video.size}` },
        body: video.bytes.subarray(start, end),
      });
      if (!res.ok) throw new Error(`TikTok upload failed on chunk ${i + 1}/${totalChunkCount} (${res.status}).`);
    }

    // 4. Publishing is asynchronous: poll briefly for the outcome.
    let postId: string | undefined;
    for (let i = 0; i < STATUS_POLLS; i++) {
      const s = await api<{ status?: string; fail_reason?: string; publicaly_available_post_id?: (string | number)[] }>(
        token,
        "/post/publish/status/fetch/",
        { publish_id: init.publish_id },
      );
      if (s?.status === "FAILED") throw new Error(`TikTok rejected the video: ${s.fail_reason ?? "unknown reason"}.`);
      if (s?.status === "PUBLISH_COMPLETE") {
        postId = s.publicaly_available_post_id?.[0]?.toString();
        break;
      }
      await sleep(STATUS_POLL_MS);
    }

    return {
      externalPostId: postId ?? init.publish_id,
      permalink: postId ? `https://www.tiktok.com/@${account.handle}/video/${postId}` : `https://www.tiktok.com/@${account.handle}`,
    };
  },

  async fetchInbox(_account: AdapterAccount): Promise<InboxMessage[]> {
    return [];
  },
  async reply(): Promise<void> {
    throw new Error("TikTok has no comment API for posting apps.");
  },

  async fetchMetrics(account: AdapterAccount): Promise<MetricPoint[]> {
    const token = await tokenFor(account);
    const data = await api<{ user?: { follower_count?: number; video_count?: number } }>(
      token,
      "/user/info/?fields=follower_count,video_count",
    );
    const points: MetricPoint[] = [];
    if (data?.user?.follower_count != null) points.push({ kind: "followers", value: data.user.follower_count });
    if (data?.user?.video_count != null) points.push({ kind: "posts", value: data.user.video_count });
    return points;
  },
};
