// Pure image transforms (sharp). No DB/filesystem — unit-testable.

import sharp from "sharp";

export const MAX_EDGE = 2048;

export interface NormalizedImage {
  bytes: Uint8Array<ArrayBuffer>;
  width: number;
  height: number;
}

const toOwned = (b: Buffer): Uint8Array<ArrayBuffer> => new Uint8Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer);

// Decode -> auto-rotate -> fit within MAX_EDGE -> flatten transparency -> JPEG.
// sharp drops all metadata (EXIF incl. GPS, XMP, ICC beyond sRGB) unless asked to keep it.
export async function normalizeImage(input: Uint8Array): Promise<NormalizedImage> {
  const meta = await sharp(input).metadata(); // throws on non-images
  if (!meta.format || !["jpeg", "png", "webp", "gif"].includes(meta.format)) {
    throw new Error(`Unsupported image format: ${meta.format ?? "unknown"}`);
  }
  const { data, info } = await sharp(input, { animated: false })
    .rotate()
    .resize({ width: MAX_EDGE, height: MAX_EDGE, fit: "inside", withoutEnlargement: true })
    .flatten({ background: "#ffffff" })
    .jpeg({ quality: 88, mozjpeg: true })
    .toBuffer({ resolveWithObject: true });
  return { bytes: toOwned(data), width: info.width, height: info.height };
}

// Re-encode a JPEG until it fits within maxBytes (e.g. Bluesky's 1 MB blob limit),
// lowering quality first, then dimensions.
export async function fitJpegWithin(input: Uint8Array, maxBytes: number): Promise<NormalizedImage> {
  const meta = await sharp(input).metadata();
  if (input.byteLength <= maxBytes) {
    return { bytes: new Uint8Array(input) as Uint8Array<ArrayBuffer>, width: meta.width ?? 0, height: meta.height ?? 0 };
  }
  let edge = Math.max(meta.width ?? MAX_EDGE, meta.height ?? MAX_EDGE);
  for (let attempt = 0; attempt < 8; attempt++) {
    for (const quality of [80, 70, 60]) {
      const { data, info } = await sharp(input)
        .resize({ width: edge, height: edge, fit: "inside", withoutEnlargement: true })
        .jpeg({ quality, mozjpeg: true })
        .toBuffer({ resolveWithObject: true });
      if (data.byteLength <= maxBytes) return { bytes: toOwned(data), width: info.width, height: info.height };
    }
    edge = Math.round(edge * 0.75);
  }
  throw new Error("Couldn't compress the image small enough.");
}
