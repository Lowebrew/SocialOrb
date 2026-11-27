"use client";

import { useActionState, useState } from "react";
import { connectAccountAction } from "@/app/actions/accounts";
import type { Network } from "@/lib/shared/types";

const OPTIONS: { value: Network; label: string; secretLabel: string; secretHint: string; live: boolean }[] = [
  { value: "bluesky", label: "Bluesky", secretLabel: "App password", secretHint: "Bluesky app → Settings → App Passwords. Real connection.", live: true },
  { value: "reddit", label: "Reddit", secretLabel: "(stub — not required)", secretHint: "Stub adapter. Live OAuth is a fast follow.", live: false },
  { value: "facebook", label: "Facebook", secretLabel: "(stub — not required)", secretHint: "Stub adapter. Needs a reviewed Meta app.", live: false },
  { value: "instagram", label: "Instagram", secretLabel: "(stub — not required)", secretHint: "Stub adapter. Needs a reviewed Meta app.", live: false },
  { value: "x", label: "Twitter / X", secretLabel: "(stub — not required)", secretHint: "Post-only. Set X_CLIENT_ID/SECRET for live OAuth.", live: false },
  { value: "nextdoor", label: "Nextdoor", secretLabel: "(stub — not required)", secretHint: "Stub. Live posting needs Nextdoor Publish API access (partner application).", live: false },
  { value: "youtube", label: "YouTube", secretLabel: "(stub — not required)", secretHint: "Stub. Publishing = video upload (Google OAuth + verification).", live: false },
  { value: "tiktok", label: "TikTok", secretLabel: "(stub — not required)", secretHint: "Stub. Publishing = video upload (app audit required).", live: false },
  { value: "twitch", label: "Twitch", secretLabel: "(stub — not required)", secretHint: "Stub. Streaming platform — chat/clips/analytics, no feed posts.", live: false },
];

export function ConnectForm({
  redditLive,
  metaLive,
  xLive,
}: {
  redditLive: boolean;
  metaLive: boolean;
  xLive: boolean;
}) {
  const [state, formAction, pending] = useActionState(connectAccountAction, {});
  const [network, setNetwork] = useState<Network>("bluesky");
  const opt = OPTIONS.find((o) => o.value === network)!;
  const isRedditOAuth = network === "reddit" && redditLive;
  const isMetaOAuth = (network === "facebook" || network === "instagram") && metaLive;
  const isXOAuth = network === "x" && xLive;

  function liveFor(n: Network): boolean {
    if (n === "reddit") return redditLive;
    if (n === "facebook" || n === "instagram") return metaLive;
    if (n === "x") return xLive;
    return OPTIONS.find((o) => o.value === n)?.live ?? false;
  }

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

      {isRedditOAuth ? (
        <div style={{ marginTop: 16 }}>
          <p className="muted" style={{ fontSize: 13 }}>
            Reddit is configured for live OAuth. Connect your account securely via Reddit — no
            password is entered here.
          </p>
          <a className="btn" href="/api/oauth/reddit/start" style={{ marginTop: 8 }}>
            Connect with Reddit →
          </a>
        </div>
      ) : isMetaOAuth ? (
        <div style={{ marginTop: 16 }}>
          <p className="muted" style={{ fontSize: 13 }}>
            Meta is configured for live OAuth. One connect authorizes both your Facebook Pages and
            any linked Instagram Business accounts — no password is entered here.
          </p>
          <a className="btn" href="/api/oauth/meta/start" style={{ marginTop: 8 }}>
            Connect with Facebook →
          </a>
        </div>
      ) : isXOAuth ? (
        <div style={{ marginTop: 16 }}>
          <p className="muted" style={{ fontSize: 13 }}>
            X is configured for live OAuth (post-only). Connect securely via X — no password is
            entered here.
          </p>
          <a className="btn" href="/api/oauth/x/start" style={{ marginTop: 8 }}>
            Connect with X →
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
