// Display metadata for each network. Kept free of adapter/DB imports so client
// components (e.g. the composer) can use it without bundling server code.

import type { Network, NetworkMeta } from "@/lib/shared/types";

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
  linkedin: { network: "linkedin", label: "LinkedIn", color: "#0a66c2", access: "register-app" },
};
