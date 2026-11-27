// Image uploads: validation, normalisation and local-disk storage.
//
// Every upload is decoded with sharp (so only real images are accepted, whatever
// the browser claimed), auto-rotated from EXIF, stripped of ALL metadata (phone
// photos carry GPS coordinates), scaled so the longest edge is <= 2048px, and
// re-encoded as JPEG (Instagram only accepts JPEG). Animated GIFs become stills.

// Server-side only (filesystem + DB). Not marked "server-only" because the
// standalone worker (plain Node via tsx) imports it through the adapters.

import { randomBytes } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { prisma } from "@/lib/db/client";
import { normalizeImage } from "./image";
import { signMediaPath } from "./signed";

export const MAX_UPLOAD_BYTES = Number(process.env.MAX_IMAGE_BYTES) || 20 * 1024 * 1024;
export const MAX_IMAGES_PER_POST = 10;
const ID_RE = /^[a-f0-9]{32}$/;

export function uploadDir(): string {
  return process.env.UPLOAD_DIR || path.join(process.cwd(), "uploads");
}

function assetPath(id: string): string {
  if (!ID_RE.test(id)) throw new Error("Invalid media id.");
  return path.join(uploadDir(), `${id}.jpg`);
}

export interface StoredImage {
  id: string;
  mime: string;
  width: number;
  height: number;
}

export async function saveImage(
  file: File,
  owner: { workspaceId: string; userId: string },
): Promise<StoredImage> {
  if (file.size > MAX_UPLOAD_BYTES) {
    throw new Error(`"${file.name}" is larger than the ${Math.round(MAX_UPLOAD_BYTES / 1024 / 1024)} MB upload limit.`);
  }
  let normalized;
  try {
    normalized = await normalizeImage(new Uint8Array(await file.arrayBuffer()));
  } catch {
    throw new Error(`"${file.name}" isn't a supported image (JPEG, PNG, WebP or GIF).`);
  }

  const id = randomBytes(16).toString("hex");
  await mkdir(uploadDir(), { recursive: true });
  await writeFile(assetPath(id), normalized.bytes);
  await prisma.mediaAsset.create({
    data: {
      id,
      workspaceId: owner.workspaceId,
      uploadedById: owner.userId,
      filename: file.name.slice(0, 200),
      mime: "image/jpeg",
      size: normalized.bytes.byteLength,
      width: normalized.width,
      height: normalized.height,
    },
  });
  return { id, mime: "image/jpeg", width: normalized.width, height: normalized.height };
}

export async function readMediaBytes(id: string): Promise<Uint8Array<ArrayBuffer>> {
  const buf = await readFile(assetPath(id));
  return new Uint8Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer);
}

export async function deleteMedia(ids: string[]): Promise<void> {
  for (const id of ids) {
    if (!ID_RE.test(id)) continue;
    await rm(assetPath(id), { force: true });
  }
  if (ids.length) await prisma.mediaAsset.deleteMany({ where: { id: { in: ids } } });
}

export function isMediaId(id: string): boolean {
  return ID_RE.test(id);
}

// Absolute, signed and expiring URL a network can fetch the image from (needed by
// Instagram). Requires PUBLIC_BASE_URL — the address this server is reachable at
// from the internet. Unsigned links only work for signed-in workspace members.
export function publicMediaUrl(id: string): string | null {
  const base = process.env.PUBLIC_BASE_URL?.replace(/\/+$/, "");
  return base ? `${base}${signMediaPath(id)}` : null;
}
