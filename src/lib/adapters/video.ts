// Video sources for the video-only networks (YouTube, TikTok). A post carries a
// public https:// video URL; at publish time the server downloads it and uploads
// the bytes to the network.
//
// Because the server fetches a user-supplied URL, every hop (including redirects)
// must resolve to a PUBLIC address — otherwise an editor could make the server
// read internal services (SSRF), e.g. cloud metadata at 169.254.169.254.
// The check runs inside the connection's own DNS lookup, so the address that was
// checked is the address connected to: a hostname can't pass the check and then
// re-resolve to an internal address for the actual request (DNS rebinding).

import { lookup } from "node:dns/promises";
import type { LookupAddress } from "node:dns";
import type { IncomingMessage } from "node:http";
import https from "node:https";
import net, { type LookupFunction } from "node:net";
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
    throw new PermanentPublishError(NOT_PUBLIC);
  }
  return url;
}

const NOT_PUBLIC = "The video URL must point to a public internet host.";

// A dns.lookup replacement for outgoing connections: resolves the host and fails
// if ANY address is private, so the socket can only ever connect to a public one.
export const publicOnlyLookup: LookupFunction = (hostname, options, callback) => {
  lookup(hostname, { all: true }).then(
    (all) => {
      const addrs: LookupAddress[] = options.family ? all.filter((a) => a.family === options.family) : all;
      if (addrs.length === 0 || all.some((a) => isPrivateAddress(a.address))) {
        callback(Object.assign(new Error(`${hostname} doesn't resolve to a public address.`), { code: "EPRIVATEADDR" }), "", 4);
      } else if (options.all) {
        callback(null, addrs);
      } else {
        callback(null, addrs[0].address, addrs[0].family);
      }
    },
    (err: NodeJS.ErrnoException) => callback(err, "", 4),
  );
};

// One GET with the guarded lookup (IP-literal hosts skip DNS and are checked by
// assertPublicVideoUrl). Redirects are not followed here.
function getOnce(url: URL, signal: AbortSignal): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { lookup: publicOnlyLookup, signal, headers: { accept: "video/*, */*" } }, resolve);
    req.on("error", (err: NodeJS.ErrnoException) => {
      reject(err.code === "EPRIVATEADDR" ? new PermanentPublishError(NOT_PUBLIC) : err);
    });
  });
}

function header(res: IncomingMessage, name: string): string {
  const v = res.headers[name];
  return (Array.isArray(v) ? v[0] : v) ?? "";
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

  let res: IncomingMessage;
  for (let hop = 0; ; hop++) {
    res = await getOnce(url, signal);
    const status = res.statusCode ?? 0;
    const location = header(res, "location");
    if (status >= 300 && status < 400 && location) {
      res.resume(); // discard the redirect body
      if (hop >= MAX_REDIRECTS) throw new PermanentPublishError("The video URL redirected too many times.");
      url = await assertPublicVideoUrl(new URL(location, url).toString());
      continue;
    }
    break;
  }

  const status = res.statusCode ?? 0;
  if (status < 200 || status >= 300) {
    res.resume();
    throw new Error(`Couldn't download the video (HTTP ${status}).`);
  }
  const type = header(res, "content-type").split(";")[0].trim().toLowerCase();
  const limitMb = Math.round(maxBytes / 1024 / 1024);
  if (!type.startsWith("video/") && type !== "application/octet-stream" && type !== "binary/octet-stream") {
    res.destroy();
    throw new PermanentPublishError(`The video URL returned ${type || "an unknown content type"}, not a video file.`);
  }
  if (Number(header(res, "content-length") || 0) > maxBytes) {
    res.destroy();
    throw new PermanentPublishError(`The video is larger than the ${limitMb} MB limit.`);
  }

  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of res as AsyncIterable<Buffer>) {
    size += chunk.byteLength;
    if (size > maxBytes) {
      res.destroy();
      throw new PermanentPublishError(`The video is larger than the ${limitMb} MB limit.`);
    }
    chunks.push(chunk);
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
