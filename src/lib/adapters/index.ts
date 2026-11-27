// Adapter registry + network metadata. Core code resolves adapters only through
// getAdapter(); it never imports a concrete network module directly.

import type { Network, NetworkMeta } from "@/lib/shared/types";
import { NETWORKS } from "@/lib/shared/types";
import type { SocialAdapter } from "./types";
import { blueskyAdapter } from "./bluesky";
import {
  facebookAdapter,
  instagramAdapter,
  redditAdapter,
  xAdapter,
  nextdoorAdapter,
  youtubeAdapter,
  tiktokAdapter,
  twitchAdapter,
} from "./stub";
import { redditLiveAdapter, isRedditConfigured } from "./reddit";
import { facebookLiveAdapter, instagramLiveAdapter, isMetaConfigured } from "./meta";
import { xLiveAdapter, isXConfigured } from "./x";

export function getAdapter(network: Network): SocialAdapter {
  switch (network) {
    case "bluesky":
      return blueskyAdapter;
    // The gated networks are live when their OAuth env is configured; otherwise the
    // stub keeps the app running end-to-end.
    case "reddit":
      return isRedditConfigured() ? redditLiveAdapter : redditAdapter;
    case "facebook":
      return isMetaConfigured() ? facebookLiveAdapter : facebookAdapter;
    case "instagram":
      return isMetaConfigured() ? instagramLiveAdapter : instagramAdapter;
    case "x":
      return isXConfigured() ? xLiveAdapter : xAdapter;
    // Partner-gated Publish API — stub until Nextdoor grants access.
    case "nextdoor":
      return nextdoorAdapter;
    // Video / streaming platforms — stubs for now (live upload/streaming APIs are
    // heavier and review-gated).
    case "youtube":
      return youtubeAdapter;
    case "tiktok":
      return tiktokAdapter;
    case "twitch":
      return twitchAdapter;
    default:
      throw new Error(`No adapter registered for network "${network}".`);
  }
}

export const NETWORK_META: Record<Network, NetworkMeta> = {
  bluesky: { network: "bluesky", label: "Bluesky", color: "#1185fe", access: "open" },
  reddit: { network: "reddit", label: "Reddit", color: "#ff4500", access: "register-app" },
  facebook: { network: "facebook", label: "Facebook", color: "#1877f2", access: "app-review" },
  instagram: { network: "instagram", label: "Instagram", color: "#e1306c", access: "app-review" },
  x: { network: "x", label: "Twitter / X", color: "#71767b", access: "paid" },
  nextdoor: { network: "nextdoor", label: "Nextdoor", color: "#8ed500", access: "app-review" },
  youtube: { network: "youtube", label: "YouTube", color: "#ff0000", access: "app-review" },
  tiktok: { network: "tiktok", label: "TikTok", color: "#69c9d0", access: "app-review" },
  twitch: { network: "twitch", label: "Twitch", color: "#9146ff", access: "register-app" },
};

export function allNetworks(): Network[] {
  return [...NETWORKS];
}

// True for adapters that actually talk to a live network (vs. simulated stubs).
export function isLive(network: Network): boolean {
  if (network === "bluesky") return true;
  if (network === "reddit") return isRedditConfigured();
  if (network === "facebook" || network === "instagram") return isMetaConfigured();
  if (network === "x") return isXConfigured();
  return false;
}
