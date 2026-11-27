"use client";

import { useActionState, useEffect, useMemo, useState } from "react";
import { createPostAction } from "@/app/actions/posts";
import { NETWORK_META } from "@/lib/adapters/network-meta";
import type { Network } from "@/lib/shared/types";

export interface ComposerAccount {
  id: string;
  network: Network;
  handle: string;
  displayName: string;
  maxChars: number;
  maxMedia: number; // 0 = images aren't sent to this network
}

export function Composer({ accounts }: { accounts: ComposerAccount[] }) {
  const [state, formAction, pending] = useActionState(createPostAction, {});
  const [selected, setSelected] = useState<string[]>(accounts.map((a) => a.id));
  const [body, setBody] = useState("");
  const [mode, setMode] = useState("publish");
  // datetime-local yields wall-clock time with no zone; convert it in the browser
  // (which knows the user's zone) to an exact UTC instant for the server.
  const [scheduledLocal, setScheduledLocal] = useState("");
  const scheduledIso = useMemo(() => {
    if (!scheduledLocal) return "";
    const d = new Date(scheduledLocal);
    return isNaN(d.getTime()) ? "" : d.toISOString();
  }, [scheduledLocal]);

  const effectiveMax = useMemo(() => {
    const picked = accounts.filter((a) => selected.includes(a.id));
    if (picked.length === 0) return Infinity;
    return Math.min(...picked.map((a) => a.maxChars));
  }, [accounts, selected]);

  const redditSelected = useMemo(
    () => accounts.some((a) => selected.includes(a.id) && a.network === "reddit"),
    [accounts, selected],
  );

  const instagramSelected = useMemo(
    () => accounts.some((a) => selected.includes(a.id) && a.network === "instagram"),
    [accounts, selected],
  );

  const youtubeSelected = useMemo(
    () => accounts.some((a) => selected.includes(a.id) && a.network === "youtube"),
    [accounts, selected],
  );
  const videoSelected = useMemo(
    () => accounts.some((a) => selected.includes(a.id) && (a.network === "youtube" || a.network === "tiktok")),
    [accounts, selected],
  );

  // Selected images (previews only — the files themselves submit with the form).
  const [images, setImages] = useState<{ name: string; url: string }[]>([]);
  useEffect(() => () => images.forEach((i) => URL.revokeObjectURL(i.url)), [images]);
  const picked = useMemo(() => accounts.filter((a) => selected.includes(a.id)), [accounts, selected]);
  const noImageNetworks = useMemo(
    () => [...new Set(picked.filter((a) => a.maxMedia === 0).map((a) => NETWORK_META[a.network].label))],
    [picked],
  );
  const tooManyFor = useMemo(
    () => picked.filter((a) => a.maxMedia > 0 && images.length > a.maxMedia),
    [picked, images.length],
  );

  const over = body.length > effectiveMax;

  function toggle(id: string) {
    setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  }

  if (accounts.length === 0) {
    return (
      <div className="notice warn">
        No accounts connected yet. Head to <a href="/accounts">Accounts</a> to connect one first.
      </div>
    );
  }

  return (
    <form action={formAction}>
      {state?.error && <div className="errbox">{state.error}</div>}
      {state?.ok && <div className="okbox">{state.ok}</div>}

      <h3>Post to</h3>
      <div className="checklist">
        {accounts.map((a) => {
          const on = selected.includes(a.id);
          return (
            <label key={a.id} className={`check-item ${on ? "" : "off"}`} style={{ margin: 0 }}>
              <input
                type="checkbox"
                name="accountIds"
                value={a.id}
                checked={on}
                onChange={() => toggle(a.id)}
                style={{ width: "auto" }}
              />
              <span className="dot" style={{ background: NETWORK_META[a.network].color }} />
              <span>{NETWORK_META[a.network].label}</span>
              <span className="muted" style={{ fontSize: 12 }}>@{a.handle}</span>
            </label>
          );
        })}
      </div>

      <label htmlFor="body">Content</label>
      <textarea id="body" name="body" value={body} onChange={(e) => setBody(e.target.value)} placeholder="What's happening?" />
      <div className="spread">
        <span className="muted" style={{ fontSize: 12 }}>
          {selected.length} account(s) selected
        </span>
        <span style={{ fontSize: 12, color: over ? "var(--danger)" : "var(--muted)" }}>
          {body.length}
          {effectiveMax !== Infinity ? ` / ${effectiveMax}` : ""} chars
        </span>
      </div>

      <label htmlFor="images">Images</label>
      <input
        id="images"
        name="images"
        type="file"
        accept="image/jpeg,image/png,image/webp,image/gif"
        multiple
        onChange={(e) => setImages(Array.from(e.target.files ?? []).map((f) => ({ name: f.name, url: URL.createObjectURL(f) })))}
      />
      {images.length > 0 && (
        <div style={{ display: "grid", gap: 8, marginTop: 8 }}>
          {images.map((img, i) => (
            <div key={img.url} className="row" style={{ gap: 8 }}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={img.url} alt="" style={{ width: 56, height: 56, objectFit: "cover", borderRadius: 6, flexShrink: 0 }} />
              <input name="imageAlt" placeholder={`Alt text for ${img.name} (describe the image)`} maxLength={1000} />
            </div>
          ))}
          <p className="muted" style={{ fontSize: 12 }}>
            Images are resized to 2048px, converted to JPEG, and stripped of location/camera metadata.
            {noImageNetworks.length > 0 && <> Images won&apos;t be included on: {noImageNetworks.join(", ")}.</>}
          </p>
          {tooManyFor.map((a) => (
            <div key={a.id} className="errbox" style={{ marginBottom: 0 }}>
              {NETWORK_META[a.network].label} allows at most {a.maxMedia} image(s) — remove some or deselect @{a.handle}.
            </div>
          ))}
        </div>
      )}

      {redditSelected && (
        <div className="notice" style={{ marginTop: 14 }}>
          <h3 style={{ marginBottom: 8 }}>Reddit options</h3>
          <label htmlFor="redditSubreddit">Subreddit</label>
          <input id="redditSubreddit" name="redditSubreddit" placeholder="test  (without r/)" />
          <label htmlFor="redditTitle">Post title</label>
          <input id="redditTitle" name="redditTitle" placeholder="Title for the Reddit post" />
          <p className="muted" style={{ fontSize: 12, marginTop: 4 }}>
            Reddit requires a target subreddit and a title. The body above becomes the post text.
          </p>
        </div>
      )}

      {instagramSelected && (
        <div className="notice" style={{ marginTop: 14 }}>
          <h3 style={{ marginBottom: 8 }}>Instagram options</h3>
          <label htmlFor="instagramImageUrl">Image URL (only if you didn&apos;t attach images above)</label>
          <input id="instagramImageUrl" name="instagramImageUrl" placeholder="https://…/photo.jpg" />
          <p className="muted" style={{ fontSize: 12, marginTop: 4 }}>
            Instagram can&apos;t post text only — attach at least one image above (several become a
            carousel). Instagram fetches uploaded images from this server, so PUBLIC_BASE_URL must be
            set. The body above becomes the caption.
          </p>
        </div>
      )}

      {videoSelected && (
        <div className="notice" style={{ marginTop: 14 }}>
          <h3 style={{ marginBottom: 8 }}>Video options</h3>
          <label htmlFor="videoUrl">Video URL</label>
          <input id="videoUrl" name="videoUrl" placeholder="https://…/clip.mp4" />
          <p className="muted" style={{ fontSize: 12, marginTop: 4 }}>
            YouTube and TikTok are video-only. At publish time SocialTroll downloads this public
            https:// link (MP4, MOV or WebM; 256 MB limit by default) and uploads it. The body above
            becomes the description / caption.
          </p>
          {youtubeSelected && (
            <>
              <label htmlFor="youtubeTitle">YouTube title</label>
              <input id="youtubeTitle" name="youtubeTitle" maxLength={100} placeholder="Defaults to the first line of the post" />
              <label htmlFor="youtubePrivacy">YouTube visibility</label>
              <select id="youtubePrivacy" name="youtubePrivacy" defaultValue="public">
                <option value="public">Public</option>
                <option value="unlisted">Unlisted</option>
                <option value="private">Private</option>
              </select>
            </>
          )}
        </div>
      )}

      <label>When</label>
      <div className="row" style={{ flexWrap: "wrap" }}>
        {[
          { v: "publish", l: "Publish now" },
          { v: "schedule", l: "Schedule" },
          { v: "approval", l: "Request approval" },
        ].map((o) => (
          <label key={o.v} className="check-item" style={{ margin: 0 }}>
            <input type="radio" name="mode" value={o.v} checked={mode === o.v} onChange={() => setMode(o.v)} style={{ width: "auto" }} />
            {o.l}
          </label>
        ))}
      </div>

      {mode === "schedule" && (
        <>
          <label htmlFor="scheduledAtLocal">Scheduled time (your local time)</label>
          <input
            id="scheduledAtLocal"
            type="datetime-local"
            value={scheduledLocal}
            onChange={(e) => setScheduledLocal(e.target.value)}
          />
          <input type="hidden" name="scheduledAt" value={scheduledIso} />
        </>
      )}

      <button className="btn" type="submit" disabled={pending || over || selected.length === 0 || tooManyFor.length > 0} style={{ marginTop: 18 }}>
        {pending ? "Working…" : mode === "publish" ? "Publish now" : mode === "schedule" ? "Schedule post" : "Submit for approval"}
      </button>
    </form>
  );
}
