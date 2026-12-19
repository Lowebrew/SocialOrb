# Migrating from home (SQLite) to a server (Postgres + Redis)

The prototype runs on **SQLite + an in-process scheduler** so it needs zero
infrastructure. When you move to a real server, switch to **Postgres + Redis** with a
dedicated worker. The application code is provider-agnostic; only configuration and one
schema line change.

## 0. Run it at home first (containerized, still SQLite)

```bash
docker compose up --build
```

The app comes up on `http://localhost:3000` using a SQLite file on the `appdata`
volume, with the scheduler running in-process. Secrets are read from your `.env`.

## 1. Switch the Prisma datasource to Postgres

Prisma requires a static provider, so change it by hand in
[`prisma/schema.prisma`](../prisma/schema.prisma):

```prisma
datasource db {
  provider = "postgresql"   // was "sqlite"
  url      = env("DATABASE_URL")
}
```

The models are already provider-neutral (string status fields instead of enums), so
nothing else in the schema changes.

**Migrations are provider-specific.** The committed `prisma/migrations/` is for SQLite, so
create a Postgres baseline once, against an empty Postgres database, and commit it:

```bash
rm -rf prisma/migrations
DATABASE_URL="postgresql://…" npx prisma migrate dev --name init
```

`npm run db:migrate` prints this guidance if it finds SQLite migrations with a Postgres schema.
To move existing data, back up the SQLite database (`npm run backup`) and copy the rows across
with a tool such as `pgloader` before switching traffic.

## 2. Bring up the full stack

Set a strong `POSTGRES_PASSWORD` in `.env` first — the override refuses to start
without it (`.env.example` has a generation hint). Then:

```bash
docker compose -f docker-compose.yml -f docker-compose.postgres.yml up --build
```

This adds Postgres + Redis, points the app at them (`DATABASE_URL`, `REDIS_URL`), runs
a dedicated **worker** container, and disables the in-process scheduler on the web
container (`SO_DISABLE_INLINE_WORKER=1`). The web container applies migrations
(`npm run db:migrate`) + seeds on start (`RUN_MIGRATIONS=1`). Uploaded images live on a
volume shared by web and worker.

> **Upgrading a running deployment:** if `RUN_MIGRATIONS` is not set, run
> `npm run db:migrate` yourself after pulling. Databases created by the older `db push`
> setup are baselined automatically the first time — see [Updating](../README.md#updating) in
> the README. Back up first; `pg_dump` must be available for Postgres backups.

## 3. Move the scheduler to Redis/BullMQ

The scheduler is deliberately isolated in [`src/lib/core/scheduler.ts`](../src/lib/core/scheduler.ts)
and invoked the same way (`publishPost()`), so swapping the trigger is contained:

- Today: `runDueScheduledPosts()` polls the DB every ~15s (in-process, or the `worker`
  container).
- Target: enqueue a **BullMQ delayed job** at `scheduledAt` on connect/schedule, backed
  by `REDIS_URL`; the worker consumes the queue and calls the same `publishPost()`.

`REDIS_URL` is already plumbed into the worker container for this step.

## 4. Production checklist

- Generate real secrets (`SESSION_SECRET`, `TOKEN_ENCRYPTION_KEY`) — the app refuses to
  boot in production with missing/example values (see `src/lib/config.ts`).
- Serve over HTTPS (OAuth callbacks require it) — put Caddy/Traefik in front, and set
  the `*_REDIRECT_URI` env vars to the public URLs.
- Point container/orchestrator health checks at **`/api/health`** (200 = ok, 503 =
  degraded; reports DB connectivity + config errors).
- Back up the Postgres volume; move uploaded media to object storage.
