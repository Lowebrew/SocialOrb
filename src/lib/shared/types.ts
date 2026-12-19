// Shared domain types. Maps to a future `packages/shared`.

export const NETWORKS = [
  "bluesky",
  "reddit",
  "facebook",
  "instagram",
  "x",
  "nextdoor",
  "youtube",
  "tiktok",
  "twitch",
  "linkedin",
] as const;
export type Network = (typeof NETWORKS)[number];

// What a given network adapter can actually do under the CURRENT configuration.
// The UI reads these to gray out unsupported actions instead of failing at runtime.
export interface Capabilities {
  publish: boolean;
  schedule: boolean; // scheduling is handled by us, so true whenever publish is true
  inbox: {
    comments: boolean;
    mentions: boolean;
    dms: boolean;
  };
  analytics: boolean;
  // Human-readable notes explaining any limitation (e.g. "post-only on $0 budget").
  notes: string[];
  // Composer limits used for per-network validation/preview.
  limits: {
    maxChars: number;
    maxMedia: number;
  };
}

export interface NetworkMeta {
  network: Network;
  label: string;
  color: string; // brand-ish accent for the UI
  // Approval / access friction, surfaced in the Accounts UI.
  access: "open" | "register-app" | "app-review" | "paid";
}

export interface Draft {
  body: string;
  media: MediaDescriptor[];
  // Network-specific extras keyed by network, e.g.
  //   { reddit: { subreddit: "test", title: "Hello" } }
  // Adapters read only their own key; others ignore it.
  extra?: Partial<Record<Network, Record<string, string>>>;
}

// An image attached to a post (bytes live in the media store, keyed by assetId).
export interface MediaDescriptor {
  assetId: string;
  mime: string;
  width: number;
  height: number;
  alt?: string;
}

export interface PublishResult {
  externalPostId: string;
  permalink?: string;
}

export interface InboxMessage {
  externalId: string;
  // Conversation key (same value = same inbox thread). Omitted = its own thread.
  threadKey?: string;
  kind: "comment" | "mention" | "dm";
  author: string;
  body: string;
  permalink?: string;
  createdAt: Date;
}

// Engagement on one published post. Fields a network doesn't expose stay undefined.
export interface PostEngagement {
  likes?: number;
  replies?: number;
  reposts?: number; // reposts / shares / quotes
  views?: number;
}

export interface MetricPoint {
  kind: "followers" | "impressions" | "engagements" | "posts";
  value: number;
}

// Credentials passed at connect time. Shape varies by network; kept generic here.
export interface ConnectInput {
  handle: string;
  secret?: string; // app password / token / etc.
  extra?: Record<string, string>;
}

// Result returned by server actions driven through useActionState forms.
export interface ActionResult {
  error?: string;
  ok?: string;
}
