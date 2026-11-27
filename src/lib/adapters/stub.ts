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

    async fetchMetrics(): Promise<MetricPoint[]> {
      if (!capabilities.analytics) return [];
      return [
        { kind: "followers", value: 1000 + Math.floor(Math.random() * 500) },
        { kind: "posts", value: 20 + Math.floor(Math.random() * 20) },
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
    limits: { maxChars: 40000, maxMedia: 0 }, // text posts only for now (matches live)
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
    limits: { maxChars: 280, maxMedia: 0 }, // text only for now (matches live)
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
    inbox: { comments: true, mentions: false, dms: false }, // chat
    analytics: true, // stream/channel stats
    notes: [
      "Streaming platform — no feed 'posts'. Manage chat, clips, and channel info only.",
      "Twitch Helix API. Whispers (DMs) are restricted/deprecated.",
    ],
    limits: { maxChars: 500, maxMedia: 0 },
  },
});
