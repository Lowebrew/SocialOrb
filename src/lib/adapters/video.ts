// Video sources for the video-only networks (YouTube, TikTok). A post carries a
// public https:// video URL; at publish time the server downloads it and uploads
// the bytes to the network.
//
// Because the server fetches a user-supplied URL, every hop (including redirects)
// must resolve to a PUBLIC address — otherwise an editor could make the server
// read internal services (SSRF), e.g. cloud metadata at 169.254.169.254.
// (A DNS-rebinding race between the check and the fetch remains; acceptable for
// an invite-only team tool, noted for production hardening.)

import { lookup } from "node:dns/promises";
import net from "node:net";
import { PermanentPublishError } from "./types";

export const MAX_VIDEO_BYTES = Number(process.env.MAX_VIDEO_BYTES) || 256 * 1024 * 1024;
const MAX_REDIRECTS = 5;
const DOWNLOAD_TIMEOUT_MS = 10 * 60_000;

export interface VideoFile {
  bytes: Uint8Array<ArrayBuffer>;
  size: number;
  mime: string;
}

export function isPrivateAddress(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split(".").map(Number);
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) || // carrier-grade NAT
      (a === 169 && b === 254) || // link-local / cloud metadata
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 198 && (b === 18 || b === 19)) ||
      a >= 224 // multicast + reserved
    );
  }
  const v6 = ip.toLowerCase();
  if (v6 === "::" || v6 === "::1") return true;
  const mapped = v6.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return isPrivateAddress(mapped[1]);
  return /^(fc|fd|fe[89ab]|ff)/.test(v6); // unique-local, link-local, multicast
}

export async function assertPublicVideoUrl(raw: string): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new PermanentPublishError("The video URL isn't a valid URL.");
  }
  if (url.protocol !== "https:") throw new PermanentPublishError("The video URL must use https://.");
  if (url.username || url.password) throw new PermanentPublishError("The video URL can't contain credentials.");

  const host = url.hostname.replace(/^\[|\]$/g, "");
  const addresses = net.isIP(host) ? [host] : (await lookup(host, { all: true })).map((a) => a.address);
  if (addresses.length === 0 || addresses.some(isPrivateAddress)) {
    throw new PermanentPublishError("The video URL must point to a public internet host.");
  }
  return url;
}

function mimeFromPath(pathname: string): string {
  const ext = pathname.toLowerCase().split(".").pop();
  if (ext === "mov") return "video/quicktime";
  if (ext === "webm") return "video/webm";
  return "video/mp4";
}

export async function downloadVideo(raw: string, maxBytes = MAX_VIDEO_BYTES): Promise<VideoFile> {
  let url = await assertPublicVideoUrl(raw);
  const signal = AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS);

  let res: Response;
  for (let hop = 0; ; hop++) {
    res = await fetch(url, { redirect: "manual", signal });
    const location = res.headers.get("location");
    if (res.status >= 300 && res.status < 400 && location) {
      if (hop >= MAX_REDIRECTS) throw new PermanentPublishError("The video URL redirected too many times.");
      url = await assertPublicVideoUrl(new URL(location, url).toString());
      continue;
    }
    break;
  }

  if (!res.ok || !res.body) throw new Error(`Couldn't download the video (HTTP ${res.status}).`);
  const type = (res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  if (!type.startsWith("video/") && type !== "application/octet-stream" && type !== "binary/octet-stream") {
    throw new PermanentPublishError(`The video URL returned ${type || "an unknown content type"}, not a video file.`);
  }
  const limitMb = Math.round(maxBytes / 1024 / 1024);
  if (Number(res.headers.get("content-length") ?? 0) > maxBytes) {
    throw new PermanentPublishError(`The video is larger than the ${limitMb} MB limit.`);
  }

  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = res.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      throw new PermanentPublishError(`The video is larger than the ${limitMb} MB limit.`);
    }
    chunks.push(value);
  }
  if (size === 0) throw new PermanentPublishError("The video URL returned an empty file.");

  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const c of chunks) {
    bytes.set(c, offset);
    offset += c.byteLength;
  }
  return { bytes, size, mime: type.startsWith("video/") ? type : mimeFromPath(url.pathname) };
}

// Chunk plan for chunked uploads (TikTok): files up to `singleMax` go in one
// chunk; larger files use fixed `chunk`-sized pieces, with the final piece
// absorbing the remainder (so it is < 2 * chunk).
export function planUploadChunks(
  size: number,
  { singleMax = 64 * 1024 * 1024, chunk = 32 * 1024 * 1024 } = {},
): { chunkSize: number; totalChunkCount: number } {
  if (size <= singleMax) return { chunkSize: size, totalChunkCount: 1 };
  return { chunkSize: chunk, totalChunkCount: Math.floor(size / chunk) };
}
