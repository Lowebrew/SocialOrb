"use client";

import { useActionState, useState } from "react";
import { connectAccountAction } from "@/app/actions/accounts";
import type { Network } from "@/lib/shared/types";

const OPTIONS: { value: Network; label: string; secretLabel: string; secretHint: string; live: boolean }[] = [
  { value: "bluesky", label: "Bluesky", secretLabel: "App password", secretHint: "Bluesky app → Settings → Privacy and security → App passwords. Tick \"Allow access to your direct messages\" to get DMs in the inbox.", live: true },
  { value: "reddit", label: "Reddit", secretLabel: "(stub — not required)", secretHint: "Stub. Set REDDIT_CLIENT_ID/SECRET for live OAuth.", live: false },
  { value: "facebook", label: "Facebook", secretLabel: "(stub — not required)", secretHint: "Stub. Set FACEBOOK_APP_ID/SECRET for live OAuth (needs a reviewed Meta app).", live: false },
  { value: "instagram", label: "Instagram", secretLabel: "(stub — not required)", secretHint: "Stub. Set FACEBOOK_APP_ID/SECRET for live OAuth (needs a reviewed Meta app).", live: false },
  { value: "x", label: "Twitter / X", secretLabel: "(stub — not required)", secretHint: "Post-only. Set X_CLIENT_ID/SECRET for live OAuth.", live: false },
  { value: "nextdoor", label: "Nextdoor", secretLabel: "(stub — not required)", secretHint: "Stub. Live posting needs Nextdoor Publish API access (partner application).", live: false },
  { value: "youtube", label: "YouTube", secretLabel: "(stub — not required)", secretHint: "Stub. Set YOUTUBE_CLIENT_ID/SECRET for live OAuth (video upload).", live: false },
  { value: "tiktok", label: "TikTok", secretLabel: "(stub — not required)", secretHint: "Stub. Set TIKTOK_CLIENT_KEY/SECRET for live OAuth (video upload).", live: false },
  { value: "twitch", label: "Twitch", secretLabel: "(stub — not required)", secretHint: "Stub. Set TWITCH_CLIENT_ID/SECRET for live OAuth (follower analytics).", live: false },
  { value: "linkedin", label: "LinkedIn", secretLabel: "(stub — not required)", secretHint: "Stub. Set LINKEDIN_CLIENT_ID/SECRET for live OAuth (text + one image).", live: false },
];

// Networks connected through an OAuth redirect when their env is configured.
const OAUTH: Partial<Record<Network, { href: string; button: string; blurb: string }>> = {
  reddit: {
    href: "/api/oauth/reddit/start",
    button: "Connect with Reddit →",
    blurb: "Reddit is configured for live OAuth. Connect your account securely via Reddit — no password is entered here.",
  },
  facebook: {
    href: "/api/oauth/meta/start",
    button: "Connect with Facebook →",
    blurb: "Meta is configured for live OAuth. One connect authorizes both your Facebook Pages and any linked Instagram Business accounts — no password is entered here.",
  },
  x: {
    href: "/api/oauth/x/start",
    button: "Connect with X →",
    blurb: "X is configured for live OAuth (post-only). Connect securely via X — no password is entered here.",
  },
  youtube: {
    href: "/api/oauth/youtube/start",
    button: "Connect with Google →",
    blurb: "YouTube is configured for live OAuth. Sign in with the Google account that owns the channel — no password is entered here.",
  },
  tiktok: {
    href: "/api/oauth/tiktok/start",
    button: "Connect with TikTok →",
    blurb: "TikTok is configured for live OAuth (video posting + follower stats). Connect securely via TikTok — no password is entered here.",
  },
  twitch: {
    href: "/api/oauth/twitch/start",
    button: "Connect with Twitch →",
    blurb: "Twitch is configured for live OAuth (follower analytics; Twitch has no feed posts). Connect securely via Twitch — no password is entered here.",
  },
  linkedin: {
    href: "/api/oauth/linkedin/start",
    button: "Connect with LinkedIn →",
    blurb: "LinkedIn is configured for live OAuth (post-only: text plus one image). Connect securely via LinkedIn — no password is entered here.",
  },
};
OAUTH.instagram = OAUTH.facebook;

export function ConnectForm({ live, blueskyOAuth = false }: { live: Partial<Record<Network, boolean>>; blueskyOAuth?: boolean }) {
  const [state, formAction, pending] = useActionState(connectAccountAction, {});
  const [network, setNetwork] = useState<Network>("bluesky");
  const opt = OPTIONS.find((o) => o.value === network)!;

  function liveFor(n: Network): boolean {
    return live[n] ?? OPTIONS.find((o) => o.value === n)?.live ?? false;
  }
  const oauth = liveFor(network) ? OAUTH[network] : undefined;

  return (
    <div>
      {state?.error && <div className="errbox">{state.error}</div>}
      {state?.ok && <div className="okbox">{state.ok}</div>}

      <label htmlFor="network">Network</label>
      <select id="network" name="network" value={network} onChange={(e) => setNetwork(e.target.value as Network)}>
        {OPTIONS.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label} {liveFor(o.value) ? "(live)" : "(stub)"}
          </option>
        ))}
      </select>

      {network === "bluesky" && blueskyOAuth && (
        <form action="/api/oauth/bluesky/start" method="get" style={{ marginTop: 16 }}>
          <p className="muted" style={{ fontSize: 13 }}>
            Recommended: sign in on Bluesky&apos;s own page (OAuth). No app password to create, DMs included, and you can
            revoke access from your Bluesky settings.
          </p>
          <label htmlFor="bsky-oauth-handle">Handle</label>
          <input id="bsky-oauth-handle" name="handle" placeholder="yourname.bsky.social" required />
          <button className="btn" type="submit" style={{ marginTop: 12 }}>Sign in with Bluesky</button>
          <p className="muted" style={{ fontSize: 12, marginTop: 16, marginBottom: 0 }}>Or connect with an app password:</p>
        </form>
      )}

      {oauth ? (
        <div style={{ marginTop: 16 }}>
          <p className="muted" style={{ fontSize: 13 }}>{oauth.blurb}</p>
          <a className="btn" href={oauth.href} style={{ marginTop: 8 }}>
            {oauth.button}
          </a>
        </div>
      ) : (
        <form action={formAction}>
          <label htmlFor="handle">{network === "reddit" ? "Username" : "Handle"}</label>
          <input id="handle" name="handle" placeholder={network === "bluesky" ? "yourname.bsky.social" : "your handle"} required />

          <input type="hidden" name="network" value={network} />
          <label htmlFor="secret">{opt.secretLabel}</label>
          <input id="secret" name="secret" type="password" placeholder={opt.live ? "app password" : "leave blank"} />
          <p className="muted" style={{ fontSize: 12, marginTop: 4 }}>{opt.secretHint}</p>

          <button className="btn" type="submit" disabled={pending} style={{ marginTop: 16 }}>
            {pending ? "Connecting…" : "Connect account"}
          </button>
        </form>
      )}
    </div>
  );
}
