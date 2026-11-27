"use client";

import { useActionState, useEffect, useMemo, useState } from "react";
import { createPostAction, updatePostAction } from "@/app/actions/posts";
import { NETWORK_META } from "@/lib/adapters/network-meta";
import type { MediaDescriptor, Network } from "@/lib/shared/types";

export interface ComposerAccount {
  id: string;
  network: Network;
  handle: string;
  displayName: string;
  maxChars: number;
  maxMedia: number; // 0 = images aren't sent to this network
}

type Mode = "publish" | "schedule" | "approval" | "draft";

// Pre-filled values when editing an existing post.
export interface ComposerInitial {
  postId: string;
  body: string;
  accountIds: string[];
  mode: Mode;
  scheduledAt: string | null; // ISO
  config: Record<string, Record<string, string>>;
  media: MediaDescriptor[];
}

const MODES: { v: Mode; l: string }[] = [
  { v: "publish", l: "Publish now" },
  { v: "schedule", l: "Schedule" },
  { v: "approval", l: "Request approval" },
  { v: "draft", l: "Save draft" },
];

// ISO instant -> "YYYY-MM-DDTHH:mm" in the browser's local time (datetime-local format).
function toLocalInput(iso: string): string {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function Composer({ accounts, initial }: { accounts: ComposerAccount[]; initial?: ComposerInitial }) {
  const editing = !!initial;
  const [state, formAction, pending] = useActionState(editing ? updatePostAction : createPostAction, {});
  const [selected, setSelected] = useState<string[]>(initial ? initial.accountIds : accounts.map((a) => a.id));
  const [body, setBody] = useState(initial?.body ?? "");
  const [mode, setMode] = useState<Mode>(initial?.mode ?? "publish");
  // datetime-local yields wall-clock time with no zone; convert it in the browser
  // (which knows the user's zone) to an exact UTC instant for the server.
  const [scheduledLocal, setScheduledLocal] = useState("");
  useEffect(() => {
    // Set after mount: the server doesn't know the browser's timezone.
    if (initial?.scheduledAt) setScheduledLocal(toLocalInput(initial.scheduledAt));
  }, [initial?.scheduledAt]);
  const scheduledIso = useMemo(() => {
    if (!scheduledLocal) return "";
    const d = new Date(scheduledLocal);
    return isNaN(d.getTime()) ? "" : d.toISOString();
  }, [scheduledLocal]);

  const picked = useMemo(() => accounts.filter((a) => selected.includes(a.id)), [accounts, selected]);
  const has = (n: Network) => picked.some((a) => a.network === n);
  const effectiveMax = picked.length ? Math.min(...picked.map((a) => a.maxChars)) : Infinity;

  // Existing images (editing) the user keeps, plus newly chosen files (previews only —
  // the files themselves submit with the form).
  const [kept, setKept] = useState<string[]>(initial?.media.map((m) => m.assetId) ?? []);
  const [images, setImages] = useState<{ name: string; url: string }[]>([]);
  useEffect(() => () => images.forEach((i) => URL.revokeObjectURL(i.url)), [images]);
  const imageCount = kept.length + images.length;
  const noImageNetworks = [...new Set(picked.filter((a) => a.maxMedia === 0).map((a) => NETWORK_META[a.network].label))];
  const tooManyFor = picked.filter((a) => a.maxMedia > 0 && imageCount > a.maxMedia);

  const over = body.length > effectiveMax;
  const cfg = initial?.config ?? {};

  function toggle(id: string) {
    setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  }

  if (accounts.length === 0 && !editing) {
    return (
      <div className="notice warn">
        No accounts connected yet. Head to <a href="/accounts">Accounts</a> to connect one first.
      </div>
    );
  }

  const submitLabel = pending
    ? "Working…"
    : mode === "publish"
    ? "Publish now"
    : mode === "schedule"
    ? editing ? "Save & schedule" : "Schedule post"
    : mode === "approval"
    ? "Submit for approval"
    : "Save draft";

  return (
    <form action={formAction}>
      {state?.error && <div className="errbox">{state.error}</div>}
      {state?.ok && <div className="okbox">{state.ok}</div>}
      {initial && <input type="hidden" name="postId" value={initial.postId} />}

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
      {initial && initial.media.length > 0 && (
        <div style={{ display: "grid", gap: 8, marginBottom: 8 }}>
          {initial.media.map((m) => {
            const on = kept.includes(m.assetId);
            return (
              <div key={m.assetId} className="row" style={{ gap: 8, opacity: on ? 1 : 0.45 }}>
                <input
                  type="checkbox"
                  name="keepMedia"
                  value={m.assetId}
                  checked={on}
                  onChange={() => setKept((k) => (on ? k.filter((x) => x !== m.assetId) : [...k, m.assetId]))}
                  style={{ width: "auto" }}
                  aria-label="Keep this image"
                />
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={`/api/media/${m.assetId}`} alt="" style={{ width: 56, height: 56, objectFit: "cover", borderRadius: 6, flexShrink: 0 }} />
                <input name={`alt_${m.assetId}`} defaultValue={m.alt ?? ""} placeholder="Alt text (describe the image)" maxLength={1000} disabled={!on} />
              </div>
            );
          })}
        </div>
      )}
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
          {images.map((img) => (
            <div key={img.url} className="row" style={{ gap: 8 }}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={img.url} alt="" style={{ width: 56, height: 56, objectFit: "cover", borderRadius: 6, flexShrink: 0 }} />
              <input name="imageAlt" placeholder={`Alt text for ${img.name} (describe the image)`} maxLength={1000} />
            </div>
          ))}
        </div>
      )}
      {imageCount > 0 && (
        <>
          <p className="muted" style={{ fontSize: 12, marginTop: 6 }}>
            Images are resized to 2048px, converted to JPEG, and stripped of location/camera metadata.
            {noImageNetworks.length > 0 && <> Images won&apos;t be included on: {noImageNetworks.join(", ")}.</>}
          </p>
          {tooManyFor.map((a) => (
            <div key={a.id} className="errbox" style={{ marginBottom: 0 }}>
              {NETWORK_META[a.network].label} allows at most {a.maxMedia} image(s) — remove some or deselect @{a.handle}.
            </div>
          ))}
        </>
      )}

      {has("reddit") && (
        <div className="notice" style={{ marginTop: 14 }}>
          <h3 style={{ marginBottom: 8 }}>Reddit options</h3>
          <label htmlFor="redditSubreddit">Subreddit</label>
          <input id="redditSubreddit" name="redditSubreddit" defaultValue={cfg.reddit?.subreddit ?? ""} placeholder="test  (without r/)" />
          <label htmlFor="redditTitle">Post title</label>
          <input id="redditTitle" name="redditTitle" defaultValue={cfg.reddit?.title ?? ""} placeholder="Title for the Reddit post" />
          <p className="muted" style={{ fontSize: 12, marginTop: 4 }}>
            Reddit requires a target subreddit and a title. The body above becomes the post text.
          </p>
        </div>
      )}

      {has("instagram") && (
        <div className="notice" style={{ marginTop: 14 }}>
          <h3 style={{ marginBottom: 8 }}>Instagram options</h3>
          <label htmlFor="instagramImageUrl">Image URL (only if you didn&apos;t attach images above)</label>
          <input id="instagramImageUrl" name="instagramImageUrl" defaultValue={cfg.instagram?.imageUrl ?? ""} placeholder="https://…/photo.jpg" />
          <p className="muted" style={{ fontSize: 12, marginTop: 4 }}>
            Instagram can&apos;t post text only — attach at least one image above (several become a
            carousel). Instagram fetches uploaded images from this server, so PUBLIC_BASE_URL must be
            set. The body above becomes the caption.
          </p>
        </div>
      )}

      {(has("youtube") || has("tiktok")) && (
        <div className="notice" style={{ marginTop: 14 }}>
          <h3 style={{ marginBottom: 8 }}>Video options</h3>
          <label htmlFor="videoUrl">Video URL</label>
          <input id="videoUrl" name="videoUrl" defaultValue={cfg.youtube?.videoUrl || cfg.tiktok?.videoUrl || ""} placeholder="https://…/clip.mp4" />
          <p className="muted" style={{ fontSize: 12, marginTop: 4 }}>
            YouTube and TikTok are video-only. At publish time SocialTroll downloads this public
            https:// link (MP4, MOV or WebM; 256 MB limit by default) and uploads it. The body above
            becomes the description / caption.
          </p>
          {has("youtube") && (
            <>
              <label htmlFor="youtubeTitle">YouTube title</label>
              <input id="youtubeTitle" name="youtubeTitle" defaultValue={cfg.youtube?.title ?? ""} maxLength={100} placeholder="Defaults to the first line of the post" />
              <label htmlFor="youtubePrivacy">YouTube visibility</label>
              <select id="youtubePrivacy" name="youtubePrivacy" defaultValue={cfg.youtube?.privacy ?? "public"}>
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
        {MODES.map((o) => (
          <label key={o.v} className="check-item" style={{ margin: 0 }}>
            <input type="radio" name="mode" value={o.v} checked={mode === o.v} onChange={() => setMode(o.v)} style={{ width: "auto" }} />
            {o.l}
          </label>
        ))}
      </div>

      {mode !== "publish" && (
        <>
          <label htmlFor="scheduledAtLocal">
            {mode === "schedule"
              ? "Scheduled time (your local time)"
              : mode === "approval"
              ? "Publish at (optional — otherwise as soon as it's approved)"
              : "Planned time (optional)"}
          </label>
          <input
            id="scheduledAtLocal"
            type="datetime-local"
            value={scheduledLocal}
            onChange={(e) => setScheduledLocal(e.target.value)}
          />
          <input type="hidden" name="scheduledAt" value={scheduledIso} />
        </>
      )}

      <button
        className="btn"
        type="submit"
        disabled={pending || over || (selected.length === 0 && mode !== "draft") || tooManyFor.length > 0}
        style={{ marginTop: 18 }}
      >
        {submitLabel}
      </button>
    </form>
  );
}
