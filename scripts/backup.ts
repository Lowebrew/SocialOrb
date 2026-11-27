// Backs up the database and uploaded images into BACKUP_DIR/<timestamp>/.
//
//   npm run backup                      (Docker: docker compose exec web npm run backup)
//
// SQLite: a consistent snapshot via `VACUUM INTO`, safe while the app is running.
// Postgres: `pg_dump --format=custom` (pg_dump must be installed).
// Uploads: copied as-is (skipped with MEDIA_STORAGE=s3 — they already live in the
// bucket; turn on bucket versioning). Keeps the newest BACKUP_KEEP backups (default 14).
//
// Off-box: when S3 is configured (S3_BUCKET …), each backup is also uploaded to
// backups/<timestamp>/ in the bucket and the newest BACKUP_S3_KEEP (default
// BACKUP_KEEP) are kept there. BACKUP_S3=0 turns shipping off.
//
// Restore (app stopped): `npm run backup:fetch -- latest` to download from the bucket
// if needed, then copy db.sqlite over the DATABASE_URL file (or
// `pg_restore --clean -d "$DATABASE_URL" db.dump`), and copy uploads/ back to UPLOAD_DIR.

import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { s3Store } from "../src/lib/storage/s3";

const backupRoot = path.resolve(process.env.BACKUP_DIR || "backups");
const keep = Math.max(1, Number(process.env.BACKUP_KEEP) || 14);
const uploadDir = path.resolve(process.env.UPLOAD_DIR || "uploads");
const dbUrl = process.env.DATABASE_URL ?? "";

async function main() {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const dest = path.join(backupRoot, stamp);
  mkdirSync(dest, { recursive: true });

  let database: string;
  if (dbUrl.startsWith("file:")) {
    const file = path.join(dest, "db.sqlite");
    const prisma = new PrismaClient();
    try {
      await prisma.$executeRawUnsafe(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
    } finally {
      await prisma.$disconnect();
    }
    database = `sqlite (${(statSync(file).size / 1024 / 1024).toFixed(2)} MB)`;
  } else if (/^postgres(ql)?:/.test(dbUrl)) {
    const file = path.join(dest, "db.dump");
    const res = spawnSync("pg_dump", ["--format=custom", `--file=${file}`, dbUrl], { stdio: "inherit" });
    if (res.error || res.status !== 0) throw new Error("pg_dump failed — is it installed and on PATH?");
    database = "postgres (pg_dump custom format)";
  } else {
    throw new Error("DATABASE_URL is missing or not a sqlite/postgres URL.");
  }

  let images: number | string = 0;
  if (process.env.MEDIA_STORAGE === "s3") {
    images = "in object storage (media/)";
  } else if (existsSync(uploadDir)) {
    cpSync(uploadDir, path.join(dest, "uploads"), { recursive: true });
    images = readdirSync(path.join(dest, "uploads")).length;
  }

  writeFileSync(
    path.join(dest, "manifest.json"),
    JSON.stringify({ createdAt: new Date().toISOString(), database, images }, null, 2),
  );
  console.log(`[backup] ${dest}\n  database: ${database}\n  images:   ${images}`);

  await shipOffBox(stamp, dest);

  // Retention: newest `keep` timestamped backups survive.
  const old = readdirSync(backupRoot)
    .filter((d) => /^\d{4}-\d{2}-\d{2}T/.test(d))
    .sort()
    .slice(0, -keep);
  for (const d of old) rmSync(path.join(backupRoot, d), { recursive: true, force: true });
  if (old.length) console.log(`[backup] removed ${old.length} old backup(s); keeping ${keep}`);
}

// Upload this backup to the bucket and prune old remote backups.
async function shipOffBox(stamp: string, dest: string): Promise<void> {
  const store = s3Store();
  if (!store || process.env.BACKUP_S3 === "0") {
    console.log("[backup] off-box copy: not configured (set S3_BUCKET… to ship backups to object storage)");
    return;
  }
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else files.push(full);
    }
  };
  walk(dest);
  // manifest last: its presence marks a complete remote backup.
  files.sort((a, b) => Number(a.endsWith("manifest.json")) - Number(b.endsWith("manifest.json")));
  for (const file of files) {
    const rel = path.relative(dest, file).split(path.sep).join("/");
    await store.put(`backups/${stamp}/${rel}`, readFileSync(file));
  }
  console.log(`[backup] off-box copy: ${files.length} file(s) -> backups/${stamp}/`);

  const remoteKeep = Math.max(1, Number(process.env.BACKUP_S3_KEEP) || keep);
  const keys = await store.list("backups/");
  const stamps = [...new Set(keys.map((k) => k.split("/")[1]).filter((d) => d && /^\d{4}-\d{2}-\d{2}T/.test(d)))].sort();
  const oldStamps = new Set(stamps.slice(0, -remoteKeep));
  for (const k of keys.filter((k) => oldStamps.has(k.split("/")[1]))) await store.delete(k);
  if (oldStamps.size) console.log(`[backup] removed ${oldStamps.size} old off-box backup(s); keeping ${remoteKeep}`);
}

main().catch((err) => {
  console.error(`[backup] failed: ${err instanceof Error ? err.message : err}`);
  process.exit(1);
});
