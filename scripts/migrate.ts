// Applies versioned migrations (prisma/migrations) — the production way to evolve
// the schema.  `npm run db:migrate`  (the Docker entrypoint runs it on start).
//
// One-time transition: databases created before migrations existed (with
// `prisma db push`) have tables but no migration history, so `migrate deploy`
// refuses them (P3005). In that case we bring the schema up to date with
// `db push` (which refuses anything that would lose data), mark the baseline
// migration as applied, and deploy whatever comes after it.

import { spawnSync } from "node:child_process";

const BASELINE = "0_init";

function prisma(args: string[]): { ok: boolean; output: string } {
  const res = spawnSync("npx", ["prisma", ...args], { encoding: "utf8", shell: process.platform === "win32" });
  const output = `${res.stdout ?? ""}${res.stderr ?? ""}`;
  process.stdout.write(output);
  return { ok: res.status === 0, output };
}

function fail(message: string): never {
  console.error(`\n[migrate] ${message}`);
  process.exit(1);
}

const deploy = prisma(["migrate", "deploy"]);
if (deploy.ok) process.exit(0);

if (/P3019|provider .* does not match/i.test(deploy.output)) {
  fail(
    "The migrations in prisma/migrations were generated for SQLite, but the schema now uses another provider.\n" +
      "After switching to Postgres, create a Postgres baseline once (see docs/MIGRATION.md):\n" +
      "  remove prisma/migrations, then run: npx prisma migrate dev --name init",
  );
}

if (!/P3005/.test(deploy.output)) fail("`prisma migrate deploy` failed — see the output above.");

console.log(`\n[migrate] Existing database without migration history — baselining it at ${BASELINE} (one time).`);
if (!prisma(["db", "push", "--skip-generate"]).ok) {
  fail("Couldn't bring the existing schema up to date without data loss. Back up the database and resolve manually.");
}
if (!prisma(["migrate", "resolve", "--applied", BASELINE]).ok) fail(`Couldn't mark ${BASELINE} as applied.`);
if (!prisma(["migrate", "deploy"]).ok) fail("`prisma migrate deploy` failed after baselining — see the output above.");
console.log("[migrate] Done. Future starts use plain `migrate deploy`.");
