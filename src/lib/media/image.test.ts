import { test } from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { fitJpegWithin, MAX_EDGE, normalizeImage } from "./image";

// Random pixels compress badly, so these images are realistically large.
function noise(width: number, height: number) {
  const raw = new Uint8Array(width * height * 3);
  for (let i = 0; i < raw.length; i++) raw[i] = (i * 2654435761) >>> 24;
  return sharp(raw, { raw: { width, height, channels: 3 } });
}

test("strips EXIF metadata including GPS location", async () => {
  const withGps = await noise(400, 300)
    .withExif({ IFD0: { Copyright: "me" }, IFD3: { GPSLatitudeRef: "N", GPSLatitude: "51/1 30/1 0/1" } })
    .jpeg()
    .toBuffer();
  assert.ok((await sharp(withGps).metadata()).exif, "fixture has EXIF");
  const out = await normalizeImage(withGps);
  assert.equal((await sharp(out.bytes).metadata()).exif, undefined);
});

test("auto-rotates sideways phone photos", async () => {
  const sideways = await noise(400, 300).withMetadata({ orientation: 6 }).jpeg().toBuffer();
  const out = await normalizeImage(sideways);
  assert.deepEqual([out.width, out.height], [300, 400]);
});

test("caps the longest edge and outputs JPEG", async () => {
  const big = await noise(3000, 1500).png().toBuffer();
  const out = await normalizeImage(big);
  assert.equal(out.width, MAX_EDGE);
  assert.equal(out.height, MAX_EDGE / 2);
  assert.equal((await sharp(out.bytes).metadata()).format, "jpeg");
});

test("rejects files that aren't images", async () => {
  await assert.rejects(normalizeImage(new TextEncoder().encode("<html>not an image</html>")));
});

test("compresses to fit Bluesky's 1 MB blob limit", async () => {
  const { bytes } = await normalizeImage(await noise(2048, 2048).png().toBuffer());
  assert.ok(bytes.byteLength > 1_000_000, "fixture starts over the limit");
  const fitted = await fitJpegWithin(bytes, 1_000_000);
  assert.ok(fitted.bytes.byteLength <= 1_000_000);
  assert.ok(fitted.width > 0 && fitted.height > 0);
});
