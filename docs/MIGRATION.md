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

## 2. Bring up the full stack

```bash
docker compose -f docker-compose.yml -f docker-compose.postgres.yml up --build
```

This adds Postgres + Redis, points the app at them (`DATABASE_URL`, `REDIS_URL`), runs
a dedicated **worker** container, and disables the in-process scheduler on the web
container (`ST_DISABLE_INLINE_WORKER=1`). The web container runs `prisma db push` +
seed on start (`RUN_MIGRATIONS=1`).

> For real deployments prefer versioned migrations over `db push`:
> `npx prisma migrate deploy` (generate them once with `prisma migrate dev`).

> **Upgrading a running deployment:** if `RUN_MIGRATIONS` is not set, run
> `npx prisma db push` yourself after pulling schema changes. In particular, commit
> `5bab649` adds the `LoginAttempt` table and sign-in fails until it exists — see
> "Upgrading an existing install" in the [README](../README.md).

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
