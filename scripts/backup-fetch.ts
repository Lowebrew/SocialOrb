// Downloads an off-box backup from object storage into BACKUP_DIR/<timestamp>/.
//
//   npm run backup:fetch                 list the backups in the bucket
//   npm run backup:fetch -- latest       download the newest complete one
//   npm run backup:fetch -- <timestamp>  download that one
//
// Then restore as described in scripts/backup.ts (app stopped).

import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { s3Store } from "../src/lib/storage/s3";

const backupRoot = path.resolve(process.env.BACKUP_DIR || "backups");

async function main() {
  const store = s3Store();
  if (!store) throw new Error("S3 isn't configured (set S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY…).");
  const keys = await store.list("backups/");
  // A backup is complete once its manifest is there (it's uploaded last).
  const complete = [...new Set(keys.filter((k) => k.endsWith("/manifest.json")).map((k) => k.split("/")[1]))].sort();
  const want = process.argv[2];
  if (!want) {
    console.log(complete.length ? `Off-box backups (oldest first):\n  ${complete.join("\n  ")}` : "No off-box backups found.");
    return;
  }
  const stamp = want === "latest" ? complete[complete.length - 1] : want;
  if (!stamp || !complete.includes(stamp)) throw new Error(`No complete backup "${want}" in the bucket.`);

  const dest = path.join(backupRoot, stamp);
  const prefix = `backups/${stamp}/`;
  let n = 0;
  for (const key of keys.filter((k) => k.startsWith(prefix))) {
    const rel = key.slice(prefix.length);
    if (!rel || rel.split("/").some((part) => part === ".." || part === "")) continue; // never write outside dest
    const bytes = await store.get(key);
    if (!bytes) continue;
    const file = path.join(dest, ...rel.split("/"));
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, bytes);
    n++;
  }
  console.log(`[backup:fetch] ${n} file(s) -> ${dest}`);
}

main().catch((err) => {
  console.error(`[backup:fetch] failed: ${err instanceof Error ? err.message : err}`);
  process.exit(1);
});
