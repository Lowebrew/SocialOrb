// Adapter registry + network metadata. Core code resolves adapters only through
// getAdapter(); it never imports a concrete network module directly.

import type { Network } from "@/lib/shared/types";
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
  linkedinAdapter,
} from "./stub";
import { redditLiveAdapter, isRedditConfigured } from "./reddit";
import { facebookLiveAdapter, instagramLiveAdapter, isMetaConfigured } from "./meta";
import { xLiveAdapter, isXConfigured } from "./x";
import { youtubeLiveAdapter, isYouTubeConfigured } from "./youtube";
import { tiktokLiveAdapter, isTikTokConfigured } from "./tiktok";
import { twitchLiveAdapter, isTwitchConfigured } from "./twitch";
import { linkedinLiveAdapter, isLinkedInConfigured } from "./linkedin";

export { NETWORK_META } from "./network-meta";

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
    case "linkedin":
      return isLinkedInConfigured() ? linkedinLiveAdapter : linkedinAdapter;
    // Partner-gated Publish API — stub until Nextdoor grants access.
    case "nextdoor":
      return nextdoorAdapter;
    // Video / streaming platforms: live when their OAuth env is configured.
    case "youtube":
      return isYouTubeConfigured() ? youtubeLiveAdapter : youtubeAdapter;
    case "tiktok":
      return isTikTokConfigured() ? tiktokLiveAdapter : tiktokAdapter;
    case "twitch":
      return isTwitchConfigured() ? twitchLiveAdapter : twitchAdapter;
    default:
      throw new Error(`No adapter registered for network "${network}".`);
  }
}

export function allNetworks(): Network[] {
  return [...NETWORKS];
}

// True for adapters that actually talk to a live network (vs. simulated stubs).
export function isLive(network: Network): boolean {
  if (network === "bluesky") return true;
  if (network === "reddit") return isRedditConfigured();
  if (network === "facebook" || network === "instagram") return isMetaConfigured();
  if (network === "x") return isXConfigured();
  if (network === "linkedin") return isLinkedInConfigured();
  if (network === "youtube") return isYouTubeConfigured();
  if (network === "tiktok") return isTikTokConfigured();
  if (network === "twitch") return isTwitchConfigured();
  return false;
}
