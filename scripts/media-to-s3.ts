// Copies images from local disk (UPLOAD_DIR) into object storage (media/<id>.jpg),
// for switching an existing install to MEDIA_STORAGE=s3. Safe to re-run: images
// already in the bucket are skipped. Local files are left in place; delete
// UPLOAD_DIR yourself once you've confirmed the switch.
//
//   npm run media:to-s3      (Docker: docker compose exec web npm run media:to-s3)

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { s3Store } from "../src/lib/storage/s3";

const uploadDir = path.resolve(process.env.UPLOAD_DIR || "uploads");

async function main() {
  const store = s3Store();
  if (!store) throw new Error("S3 isn't configured (set S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY…).");
  let files: string[] = [];
  try {
    files = readdirSync(uploadDir).filter((f) => /^[a-f0-9]{32}\.jpg$/.test(f));
  } catch {
    console.log(`[media:to-s3] no local uploads in ${uploadDir}`);
    return;
  }
  const existing = new Set(await store.list("media/"));
  let copied = 0;
  for (const f of files) {
    const key = `media/${f}`;
    if (existing.has(key)) continue;
    await store.put(key, readFileSync(path.join(uploadDir, f)), "image/jpeg");
    copied++;
  }
  console.log(`[media:to-s3] copied ${copied}, already there ${files.length - copied}. Set MEDIA_STORAGE=s3 and restart.`);
}

main().catch((err) => {
  console.error(`[media:to-s3] failed: ${err instanceof Error ? err.message : err}`);
  process.exit(1);
});
