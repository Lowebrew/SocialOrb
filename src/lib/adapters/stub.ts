// Stub adapters for the gated networks (Reddit, Facebook, Instagram, X).
// These are NOT fake in a misleading way: their capabilities() reflect the REAL
// constraints decided in the project plan, and the UI honors them. Only the network
// I/O is simulated so the compose -> approve -> schedule -> publish flow is fully
// demonstrable before the (paid / app-reviewed) real integrations are wired up.

import type {
  Capabilities,
  ConnectInput,
  Draft,
  InboxMessage,
  MetricPoint,
  PostEngagement,
  Network,
  PublishResult,
} from "@/lib/shared/types";
import type { AdapterAccount, ConnectResult, SocialAdapter } from "./types";
import { PermanentPublishError } from "./types";

function simulatedPublish(network: Network): PublishResult {
  const id = `sim_${network}_${Date.now()}`;
  return { externalPostId: id, permalink: `https://example.invalid/${network}/${id}` };
}

interface StubConfig {
  network: Network;
  capabilities: Capabilities;
}

function makeStub({ network, capabilities }: StubConfig): SocialAdapter {
  return {
    network,
    capabilities: () => capabilities,

    async connect(input: ConnectInput): Promise<ConnectResult> {
      const handle = input.handle.replace(/^@/, "").trim();
      if (!handle) throw new Error("A handle/username is required.");
      return {
        externalId: `stub_${network}_${handle}`,
        handle,
        displayName: handle,
        // Prototype stub: no real token exchange yet.
        creds: { stub: "true" },
      };
    },

    async publish(_account: AdapterAccount, _draft: Draft): Promise<PublishResult> {
      if (!capabilities.publish) {
        throw new PermanentPublishError(`${network} does not support publishing under the current plan.`);
      }
      return simulatedPublish(network);
    },

    async fetchInbox(_account: AdapterAccount): Promise<InboxMessage[]> {
      const canInbox =
        capabilities.inbox.comments || capabilities.inbox.mentions || capabilities.inbox.dms;
      if (!canInbox) return [];
      // Simulated sample so the unified inbox is demonstrable.
      return [
        {
          externalId: `stub_${network}_msg_1`,
          kind: capabilities.inbox.dms ? "dm" : "comment",
          author: "sample_user",
          body: `Sample ${network} message (stub). Real ${network} sync arrives with the live adapter.`,
          createdAt: new Date(),
        },
      ];
    },

    async reply(_account: AdapterAccount, _externalId: string, body: string): Promise<void> {
      const canInbox =
        capabilities.inbox.comments || capabilities.inbox.mentions || capabilities.inbox.dms;
      if (!canInbox) {
        throw new Error(`${network} has no inbox to reply to under the current plan.`);
      }
      if (!body.trim()) throw new Error("Reply body cannot be empty.");
      // Simulated send (stub). The live adapter posts this for real.
      console.log(`[stub:${network}] simulated reply: ${body.slice(0, 60)}`);
    },

    // Simulated, but stable per post (so charts and rankings don't jump around).
    async fetchPostMetrics(_account: AdapterAccount, ids: string[]): Promise<Record<string, PostEngagement>> {
      if (!capabilities.analytics) return {};
      const out: Record<string, PostEngagement> = {};
      for (const id of ids) {
        let h = 0;
        for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
        out[id] = { likes: h % 120, replies: (h >>> 7) % 25, reposts: (h >>> 12) % 15 };
      }
      return out;
    },

    // Simulated, but stable per account and slowly growing, so history charts look
    // like real ones instead of random noise.
    async fetchMetrics(account: AdapterAccount): Promise<MetricPoint[]> {
      if (!capabilities.analytics) return [];
      let h = 0;
      for (const ch of account.id) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
      const days = Math.floor(Date.now() / 86_400_000);
      const wobble = Math.round(Math.sin(days / 3 + (h % 7)) * 4);
      return [
        { kind: "followers", value: 500 + (h % 1500) + (days % 1000) * (1 + (h % 3)) + wobble },
        { kind: "posts", value: 20 + (h % 40) + Math.floor((days % 1000) / 7) },
      ];
    },
  };
}

export const redditAdapter = makeStub({
  network: "reddit",
  capabilities: {
    publish: true,
    schedule: true,
    inbox: { comments: true, mentions: true, dms: true },
    analytics: true,
    notes: ["Free OAuth API (rate-limited). Live adapter is a fast follow after Bluesky."],
    limits: { maxChars: 40000, maxMedia: 20 }, // image post or gallery (matches live)
  },
});

export const facebookAdapter = makeStub({
  network: "facebook",
  capabilities: {
    publish: true,
    schedule: true,
    inbox: { comments: true, mentions: false, dms: false },
    analytics: true,
    notes: [
      "Pages only (not personal profiles).",
      "Requires a reviewed Meta app + Business Verification.",
      "Messenger DMs aren't synced yet (also need an extra App Review scope).",
    ],
    limits: { maxChars: 63206, maxMedia: 10 },
  },
});

export const instagramAdapter = makeStub({
  network: "instagram",
  capabilities: {
    publish: true,
    schedule: true,
    inbox: { comments: true, mentions: false, dms: false },
    analytics: true,
    notes: [
      "Business/Creator account linked to a Facebook Page required.",
      "Requires a reviewed Meta app + Business Verification.",
      "IG DMs aren't synced yet (also need an extra App Review scope).",
    ],
    limits: { maxChars: 2200, maxMedia: 10 },
  },
});

export const xAdapter = makeStub({
  network: "x",
  capabilities: {
    publish: true,
    schedule: true,
    // DECIDED: $0 budget -> X is post-only. No inbox, no DMs, no analytics.
    inbox: { comments: false, mentions: false, dms: false },
    analytics: false,
    notes: [
      "$0 budget -> free tier only: POST-ONLY.",
      "Inbox, DMs, and analytics require a paid X API tier.",
    ],
    limits: { maxChars: 280, maxMedia: 4 }, // up to 4 images (matches live)
  },
});

// --- LinkedIn ---
// Live posting works through the public w_member_social scope (free app with the
// "Share on LinkedIn" product): text plus one image. Reading anything back — your
// own posts, comments, analytics — needs LinkedIn's approval-gated Marketing /
// Community Management products, so the live adapter is post-only.
export const linkedinAdapter = makeStub({
  network: "linkedin",
  capabilities: {
    publish: true,
    schedule: true,
    inbox: { comments: false, mentions: false, dms: false },
    analytics: false,
    notes: [
      "Set LINKEDIN_CLIENT_ID/SECRET for live OAuth (free app with 'Share on LinkedIn').",
      "Posts text plus up to 1 image; text is required (no image-only posts).",
      "Inbox and analytics need LinkedIn's approval-gated API products.",
    ],
    limits: { maxChars: 3000, maxMedia: 1 }, // matches live
  },
});

// --- Nextdoor ---
// Live posting needs Nextdoor's Publish API, which is partner-gated: you apply and
// Nextdoor issues client credentials. The API publishes posts and creates/edits
// comments, and your own posts come back with their comments (-> inbox). There is no
// DM API and no analytics in the public docs. Nextdoor doesn't publish a post-length
// limit, so maxChars/maxMedia below are placeholders to confirm once access is granted.

export const nextdoorAdapter = makeStub({
  network: "nextdoor",
  capabilities: {
    publish: true,
    schedule: true,
    inbox: { comments: true, mentions: false, dms: false },
    analytics: false,
    notes: [
      "Live posting requires Nextdoor Publish API access (partner application).",
      "Comments on your posts only — no DMs and no public analytics API.",
      "Reading posts doesn't currently support Business/Entity page accounts.",
      "Post length limit isn't published; the 8,000-char cap is a placeholder.",
    ],
    limits: { maxChars: 8000, maxMedia: 10 },
  },
});

// --- Video / streaming platforms ---
// These are NOT text-feed networks. Their capabilities reflect that reality so the
// UI stays honest: publishing means uploading a VIDEO (with review-gated APIs), and
// Twitch is a streaming platform with no feed posting at all.

export const youtubeAdapter = makeStub({
  network: "youtube",
  capabilities: {
    publish: true, // = video upload (requires a video file); not text posts
    schedule: true,
    inbox: { comments: true, mentions: false, dms: false },
    analytics: true,
    notes: [
      "Publishing = video upload (requires a video file), via the YouTube Data API.",
      "Google OAuth + app verification required. No DMs on YouTube.",
      "Community posts have very limited API access.",
    ],
    limits: { maxChars: 5000, maxMedia: 0 }, // description length; video comes from the video URL, images unused
  },
});

export const tiktokAdapter = makeStub({
  network: "tiktok",
  capabilities: {
    publish: true, // = video upload; Content Posting API requires app audit
    schedule: true,
    inbox: { comments: true, mentions: false, dms: false },
    analytics: true,
    notes: [
      "Publishing = video upload; the Content Posting API requires TikTok app audit.",
      "Video only — no text-only posts. No public DM API.",
    ],
    limits: { maxChars: 2200, maxMedia: 0 }, // video comes from the video URL, images unused
  },
});

export const twitchAdapter = makeStub({
  network: "twitch",
  capabilities: {
    publish: false, // streaming platform — no feed posting
    schedule: false,
    inbox: { comments: false, mentions: true, dms: true }, // chat @mentions + whispers (matches live)
    analytics: true, // stream/channel stats
    notes: [
      "Streaming platform — no feed 'posts'. Placeholder until TWITCH_* is configured.",
      "Live: chat messages that @mention your channel and whispers arrive in the inbox in real time.",
    ],
    limits: { maxChars: 500, maxMedia: 0 },
  },
});
