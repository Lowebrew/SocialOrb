// Pure image transforms (sharp). No DB/filesystem — unit-testable.

import sharp from "sharp";

export const MAX_EDGE = 2048;

export interface NormalizedImage {
  bytes: Uint8Array<ArrayBuffer>;
  width: number;
  height: number;
}

const toOwned = (b: Buffer): Uint8Array<ArrayBuffer> => new Uint8Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer);

// Which format the file's leading bytes say it is. Checked BEFORE handing bytes to
// sharp, so only real JPEG/PNG/WebP/GIF ever reach a decoder (an SVG or other
// format, whatever its name or claimed type, never reaches librsvg & co).
export function sniffImageFormat(b: Uint8Array): "jpeg" | "png" | "webp" | "gif" | null {
  const ascii = (from: number, to: number) => String.fromCharCode(...b.subarray(from, to));
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpeg";
  if (b.length >= 8 && b[0] === 0x89 && ascii(1, 4) === "PNG" && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) return "png";
  if (b.length >= 6 && (ascii(0, 6) === "GIF87a" || ascii(0, 6) === "GIF89a")) return "gif";
  if (b.length >= 12 && ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "webp";
  return null;
}

// Decode -> auto-rotate -> fit within MAX_EDGE -> flatten transparency -> JPEG.
// sharp drops all metadata (EXIF incl. GPS, XMP, ICC beyond sRGB) unless asked to keep it.
export async function normalizeImage(input: Uint8Array): Promise<NormalizedImage> {
  if (!sniffImageFormat(input)) throw new Error("Unsupported image format");
  const meta = await sharp(input).metadata(); // throws on corrupt images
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
