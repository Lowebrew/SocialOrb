"use client";

import { useActionState, useState } from "react";
import { connectAccountAction } from "@/app/actions/accounts";
import type { Network } from "@/lib/shared/types";

const OPTIONS: { value: Network; label: string; secretLabel: string; secretHint: string; live: boolean }[] = [
  { value: "bluesky", label: "Bluesky", secretLabel: "App password", secretHint: "Bluesky app → Settings → App Passwords. Real connection.", live: true },
  { value: "reddit", label: "Reddit", secretLabel: "(stub — not required)", secretHint: "Stub adapter. Live OAuth is a fast follow.", live: false },
  { value: "facebook", label: "Facebook", secretLabel: "(stub — not required)", secretHint: "Stub adapter. Needs a reviewed Meta app.", live: false },
  { value: "instagram", label: "Instagram", secretLabel: "(stub — not required)", secretHint: "Stub adapter. Needs a reviewed Meta app.", live: false },
  { value: "x", label: "Twitter / X", secretLabel: "(stub — not required)", secretHint: "Stub adapter. Post-only under $0 budget.", live: false },
];

export function ConnectForm({ redditLive }: { redditLive: boolean }) {
  const [state, formAction, pending] = useActionState(connectAccountAction, {});
  const [network, setNetwork] = useState<Network>("bluesky");
  const opt = OPTIONS.find((o) => o.value === network)!;
  const isRedditOAuth = network === "reddit" && redditLive;

  return (
    <div>
      {state?.error && <div className="errbox">{state.error}</div>}
      {state?.ok && <div className="okbox">{state.ok}</div>}

      <label htmlFor="network">Network</label>
      <select id="network" name="network" value={network} onChange={(e) => setNetwork(e.target.value as Network)}>
        {OPTIONS.map((o) => {
          const live = o.value === "reddit" ? redditLive : o.live;
          return (
            <option key={o.value} value={o.value}>
              {o.label} {live ? "(live)" : "(stub)"}
            </option>
          );
        })}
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
