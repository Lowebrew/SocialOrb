// Object storage against an in-process fake S3 (path-style, paginated listings):
// images stored in the bucket with MEDIA_STORAGE=s3 (signed requests, local
// fallback, delete), backups shipped off-box with remote retention, backup:fetch,
// and media:to-s3.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { seedWorkspace, setup } from "./helpers";

const env = setup();
const execFileAsync = promisify(execFile);
// Child scripts talk to the fake S3 in THIS process, so they must run async (a sync
// exec would block the event loop and the server could never answer).
async function runScript(script: string, args: string[], extra: Record<string, string>): Promise<string> {
  const { stdout } = await execFileAsync(process.execPath, ["--import", "tsx", script, ...args], {
    env: { ...process.env, ...extra },
    encoding: "utf8",
  });
  return stdout;
}

let prisma: typeof import("@/lib/db/client").prisma;
const objects = new Map<string, Buffer>();
const authHeaders: string[] = [];
let server: http.Server;
let endpoint = "";

before(async () => {
  ({ prisma } = await import("@/lib/db/client"));
  server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      authHeaders.push(String(req.headers.authorization ?? ""));
      const url = new URL(req.url!, "http://x");
      const [, bucket, ...rest] = url.pathname.split("/");
      if (bucket !== "st-bucket") return res.writeHead(404).end("<Error><Code>NoSuchBucket</Code></Error>");
      const key = rest.map(decodeURIComponent).join("/");
      if (req.method === "PUT") {
        objects.set(key, Buffer.concat(chunks));
        return res.writeHead(200).end();
      }
      if (req.method === "DELETE") {
        objects.delete(key);
        return res.writeHead(204).end();
      }
      if (req.method === "GET" && url.searchParams.get("list-type") === "2") {
        const prefix = url.searchParams.get("prefix") ?? "";
        const all = [...objects.keys()].filter((k) => k.startsWith(prefix)).sort();
        const start = Number(url.searchParams.get("continuation-token") ?? 0);
        const page = all.slice(start, start + 2); // tiny pages to exercise continuation
        const more = start + 2 < all.length;
        const xml =
          `<ListBucketResult><IsTruncated>${more}</IsTruncated>` +
          page.map((k) => `<Contents><Key>${k.replace(/&/g, "&amp;")}</Key></Contents>`).join("") +
          (more ? `<NextContinuationToken>${start + 2}</NextContinuationToken>` : "") +
          `</ListBucketResult>`;
        return res.writeHead(200, { "content-type": "application/xml" }).end(xml);
      }
      if (req.method === "GET") {
        const body = objects.get(key);
        return body ? res.writeHead(200).end(body) : res.writeHead(404).end("<Error><Code>NoSuchKey</Code></Error>");
      }
      res.writeHead(405).end();
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  endpoint = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  Object.assign(process.env, {
    S3_BUCKET: "st-bucket",
    S3_ENDPOINT: endpoint,
    S3_REGION: "auto",
    S3_ACCESS_KEY_ID: "test-key",
    S3_SECRET_ACCESS_KEY: "test-secret",
  });
});
after(async () => {
  server.close();
  await prisma.$disconnect();
  env.cleanup();
});

test("images live in the bucket with MEDIA_STORAGE=s3", async () => {
  const sharp = (await import("sharp")).default;
  const { saveImage, readMediaBytes, deleteMedia, uploadDir, mediaObjectKey } = await import("@/lib/media/store");
  const { users, ws } = await seedWorkspace(["admin"]);
  const png = await sharp({ create: { width: 20, height: 20, channels: 3, background: "blue" } }).png().toBuffer();
  const file = new File([new Uint8Array(png)], "b.png", { type: "image/png" });

  process.env.MEDIA_STORAGE = "s3";
  try {
    const img = await saveImage(file, { workspaceId: ws.id, userId: users.admin.id });
    assert.ok(objects.has(mediaObjectKey(img.id)), "stored in the bucket");
    assert.equal(existsSync(path.join(uploadDir(), `${img.id}.jpg`)), false, "not on local disk");
    assert.ok(authHeaders.at(-1)!.startsWith("AWS4-HMAC-SHA256 Credential=test-key/"), "SigV4-signed");
    const back = await readMediaBytes(img.id);
    assert.deepEqual(Buffer.from(back), objects.get(mediaObjectKey(img.id)));

    // An image uploaded before the switch (local only) is still readable.
    const legacy = "a".repeat(32);
    mkdirSync(uploadDir(), { recursive: true });
    writeFileSync(path.join(uploadDir(), `${legacy}.jpg`), Buffer.from([0xff, 0xd8, 0xff, 1, 2, 3]));
    assert.deepEqual([...(await readMediaBytes(legacy))], [0xff, 0xd8, 0xff, 1, 2, 3]);

    await deleteMedia([img.id]);
    assert.equal(objects.has(mediaObjectKey(img.id)), false, "deleted from the bucket");

    // media:to-s3 copies local images (and skips ones already there on re-run).
    assert.match(await runScript("scripts/media-to-s3.ts", [], {}), /copied 1, already there 0/);
    assert.ok(objects.has(mediaObjectKey(legacy)));
    assert.match(await runScript("scripts/media-to-s3.ts", [], {}), /copied 0, already there 1/);
  } finally {
    delete process.env.MEDIA_STORAGE;
  }
});

test("backups ship off-box, old ones are pruned, and backup:fetch restores them", async () => {
  const backupDir = path.join(env.dir, "backups");
  const run = (script: string, args: string[] = [], extra: Record<string, string> = {}) =>
    runScript(script, args, { BACKUP_DIR: backupDir, BACKUP_S3_KEEP: "2", ...extra });

  for (let i = 0; i < 3; i++) assert.match(await run("scripts/backup.ts"), /off-box copy: \d+ file\(s\)/);
  const stamps = [...new Set([...objects.keys()].filter((k) => k.startsWith("backups/")).map((k) => k.split("/")[1]))].sort();
  assert.equal(stamps.length, 2, "remote retention keeps 2");
  for (const s of stamps) {
    assert.ok(objects.has(`backups/${s}/db.sqlite`));
    assert.ok(objects.has(`backups/${s}/manifest.json`));
  }

  assert.match(await run("scripts/backup-fetch.ts"), new RegExp(stamps[1]));
  const restoreDir = path.join(env.dir, "restore");
  assert.match(await run("scripts/backup-fetch.ts", ["latest"], { BACKUP_DIR: restoreDir }), /file\(s\) ->/);
  assert.ok(readdirSync(path.join(restoreDir, stamps[1])).includes("db.sqlite"));

  // BACKUP_S3=0 keeps backups local only.
  const before = objects.size;
  assert.match(await run("scripts/backup.ts", [], { BACKUP_S3: "0" }), /off-box copy: not configured/);
  assert.equal(objects.size, before);
});
