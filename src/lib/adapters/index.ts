// Adapter registry + network metadata. Core code resolves adapters only through
// getAdapter(); it never imports a concrete network module directly.

import type { Network, NetworkMeta } from "@/lib/shared/types";
import { NETWORKS } from "@/lib/shared/types";
import type { SocialAdapter } from "./types";
import { blueskyAdapter } from "./bluesky";
import { facebookAdapter, instagramAdapter, redditAdapter, xAdapter } from "./stub";
import { redditLiveAdapter, isRedditConfigured } from "./reddit";

export function getAdapter(network: Network): SocialAdapter {
  switch (network) {
    case "bluesky":
      return blueskyAdapter;
    // Reddit is live when OAuth env is configured; otherwise the stub keeps the app running.
    case "reddit":
      return isRedditConfigured() ? redditLiveAdapter : redditAdapter;
    case "facebook":
      return facebookAdapter;
    case "instagram":
      return instagramAdapter;
    case "x":
      return xAdapter;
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
};

export function allNetworks(): Network[] {
  return [...NETWORKS];
}

// True for adapters that actually talk to a live network (vs. simulated stubs).
export function isLive(network: Network): boolean {
  if (network === "bluesky") return true;
  if (network === "reddit") return isRedditConfigured();
  return false;
}
