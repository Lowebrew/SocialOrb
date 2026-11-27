// Backs up the database and uploaded images into BACKUP_DIR/<timestamp>/.
//
//   npm run backup                      (Docker: docker compose exec web npm run backup)
//
// SQLite: a consistent snapshot via `VACUUM INTO`, safe while the app is running.
// Postgres: `pg_dump --format=custom` (pg_dump must be installed).
// Uploads: copied as-is. Keeps the newest BACKUP_KEEP backups (default 14).
// Backups on the same disk/volume aren't a disaster plan — copy them off the box.
//
// Restore (app stopped): copy db.sqlite over the DATABASE_URL file (or
// `pg_restore --clean -d "$DATABASE_URL" db.dump`), and copy uploads/ back to UPLOAD_DIR.

import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PrismaClient } from "@prisma/client";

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

  let images = 0;
  if (existsSync(uploadDir)) {
    cpSync(uploadDir, path.join(dest, "uploads"), { recursive: true });
    images = readdirSync(path.join(dest, "uploads")).length;
  }

  writeFileSync(
    path.join(dest, "manifest.json"),
    JSON.stringify({ createdAt: new Date().toISOString(), database, images }, null, 2),
  );
  console.log(`[backup] ${dest}\n  database: ${database}\n  images:   ${images}`);

  // Retention: newest `keep` timestamped backups survive.
  const old = readdirSync(backupRoot)
    .filter((d) => /^\d{4}-\d{2}-\d{2}T/.test(d))
    .sort()
    .slice(0, -keep);
  for (const d of old) rmSync(path.join(backupRoot, d), { recursive: true, force: true });
  if (old.length) console.log(`[backup] removed ${old.length} old backup(s); keeping ${keep}`);
}

main().catch((err) => {
  console.error(`[backup] failed: ${err instanceof Error ? err.message : err}`);
  process.exit(1);
});
