# 🧌 SocialTroll

Central management for **Facebook, Twitter/X, Instagram, Bluesky, Reddit, Nextdoor, YouTube,
TikTok, and Twitch** — compose & schedule, a unified inbox, analytics, and a content calendar with approvals,
for a small team.

See [`docs/PROJECT_PLAN.md`](docs/PROJECT_PLAN.md) for the full plan, roadmap, and the
platform-API reality check that shapes everything.

## Phase 0 prototype — what's here

A **runnable** vertical slice built to run with zero infrastructure (SQLite + an in-process
scheduler; no Docker/Postgres/Redis required yet):

- Invite-only login (seeded admin), signed-JWT sessions, route protection.
- **Passwords:** temporary passwords (seed, invites, admin resets) must be changed at first sign-in;
  anyone can change theirs (min 10 chars, current password required, throttled like sign-in).
  Changing or resetting a password **signs out every other session** (session versioning).
- **Workspaces** (one per brand/client): switch from the sidebar; admins create new ones and become
  their admin; roles are per workspace; inviting someone who already has an account just adds them.
  Every page, action and export is scoped to the active workspace.
- **Audit log** for admins: publishing, approvals, accounts, team changes and sign-ins, per workspace.
- **Adapter pattern** with `capabilities()` — one contract per network; the UI honors each
  network's real limits everywhere.
  - **Bluesky** — a **live** integration over the AT Protocol (`@atproto/api`): publish, inbox
    sync, threaded replies, and follower/post metrics.
  - **Reddit** — a **live-when-configured** integration over the Reddit OAuth API (submit, inbox,
    reply, karma). Set the `REDDIT_*` env vars to enable OAuth connect; unset, it falls back to the
    stub. Reddit posts require a target **subreddit + title** (collected in the composer).
  - **Facebook / Instagram** — **live-when-configured** over the Meta Graph API (one OAuth covers
    both). Set `FACEBOOK_*` to enable; unset, they fall back to stubs. IG posts require an image URL.
  - **X (Twitter)** — **live-when-configured**, **post-only** (free tier is write-only; no
    inbox/analytics/DMs). OAuth 2.0 PKCE; set `X_*` to enable, unset falls back to stub.
  - **Nextdoor** — stub adapter. Live posting needs Nextdoor's partner-gated **Publish API**
    (apply at developer.nextdoor.com; Nextdoor issues the client credentials). Comments on your
    posts can feed the inbox; no DMs or analytics API.
  - **YouTube** — **live-when-configured** over the YouTube Data API (Google OAuth; set
    `YOUTUBE_*`). Publishing = **video upload** from a video URL given in the composer (plus title
    and visibility); comments on your videos land in the inbox with replies; subscriber/video
    counts in analytics. Uploads stay private until Google verifies the app / YouTube audits it.
  - **TikTok** — **live-when-configured** over the Content Posting API (set `TIKTOK_*`).
    Publishing = **video upload** from a video URL; follower/video counts in analytics. No comment
    or DM API for posting apps. Unaudited apps post **private** (`TIKTOK_PRIVACY_LEVEL`).
  - **Twitch** — **live-when-configured** (set `TWITCH_*`) for follower analytics. **Twitch has no
    feed posting** (excluded from the composer), and chat isn't in the inbox: there's no
    chat-history API, so it needs a real-time EventSub connection (follow-up).
  - Video uploads: the server downloads the composer's https:// video URL (only public hosts;
    256 MB default limit, `MAX_VIDEO_BYTES`; buffered in memory) and uploads it at publish time.
- Compose → multi-network fan-out → **publish now / schedule / request approval**.
- **Image uploads** (up to 10 per post, with alt text), stored on local disk (`UPLOAD_DIR`; the
  Docker volume by default). Each image is auto-rotated, stripped of EXIF/GPS metadata, capped at
  2048px and saved as JPEG. Sent to Bluesky (recompressed under its 1 MB limit), Facebook
  (multi-photo posts) and Instagram (carousels — Instagram fetches images from
  `<PUBLIC_BASE_URL>/api/media/<id>`, so set `PUBLIC_BASE_URL`). X and Reddit post text only for now.
  Image links are unguessable but public, so networks can fetch them.
- Approvals queue (approve / reject with a reason), posts list with per-target delivery status,
  content calendar with month navigation and **drag-to-reschedule**.
- **Post management:** save drafts, edit anything that hasn't gone out (draft / scheduled / pending /
  failed), unschedule, delete. Editing approved content sends it back for approval unless the editor
  can approve; editing a pending post supersedes the open request.
- **Unified inbox with triage:** background sync; assign items to teammates, resolve/reopen
  (replying resolves), filter by open / assigned to me / unassigned / resolved, network and kind.
- **In-app notifications:** sidebar badges for open inbox items assigned to you and, for
  approvers, posts awaiting approval.
- **Analytics:** follower history per account (7 / 30 / 90 / 365 days) as line charts with a hover
  crosshair and a data table, change over the range, posts published, and **per-post engagement**
  (likes / replies / reposts / views where the network exposes it — Bluesky, Reddit, Facebook,
  Instagram, YouTube) with a top-posts ranking. Both export as CSV (`/api/analytics/export`).
- **AES-256-GCM encryption** of platform credentials at rest.

### How the prototype maps to the planned architecture

The plan calls for a monorepo (`apps/web`, `apps/worker`, `packages/*`) on Postgres + Redis/BullMQ.
To stay runnable on a plain Node install, the prototype is a **single Next.js app** with the same
internal boundaries, ready to extract later:

| Plan target | Prototype location |
|---|---|
| `packages/adapters` | `src/lib/adapters/` |
| `packages/core` | `src/lib/core/` (publish, scheduler) |
| `packages/db` | `prisma/` + `src/lib/db/` |
| `packages/shared` | `src/lib/shared/` + `src/lib/crypto/` |
| `apps/worker` (BullMQ) | `scripts/worker.ts` + in-process poller |
| Postgres / Redis | SQLite + DB-polling scheduler |

## Run it

```bash
npm install
cp .env.example .env        # then edit secrets (see below)
npm run db:migrate          # create/upgrade the SQLite schema (versioned migrations)
npm run seed                # create the admin user
npm run dev                 # http://localhost:3000
```

Checks (all run in CI on every push and pull request — `.github/workflows/ci.yml`):

```bash
npm run typecheck           # TypeScript
npm run lint                # ESLint (Next.js core-web-vitals + TypeScript rules), zero warnings
npm test                    # unit tests (Node's built-in runner via tsx)
npm run test:integration    # server actions/scheduler/analytics against a throwaway DB per file
npm run db:check            # fails if schema.prisma changed without a migration
npm run build               # production build
```

Changing the schema: edit `prisma/schema.prisma`, then `npm run db:migration -- <name>` to
generate and apply a migration, and commit the new folder under `prisma/migrations/`.

Log in with the seeded credentials printed by `npm run seed`
(default `admin@socialtroll.local` / `changeme123`) — you'll be asked to choose your own password.
Accounts created before this was added keep their password, so change a still-default one under
**Change password** in the sidebar.

### Upgrading an existing install

After pulling, run `npm run db:migrate`. Docker deployments do this automatically on start when
`RUN_MIGRATIONS=1` (the default for the web service). Skipping it after a schema change breaks
the app — e.g. sign-in fails until the `LoginAttempt` table (added in `5bab649`) exists.

> **Databases created before versioned migrations** (with the old `npm run db:push`) are
> switched over automatically the first time `db:migrate` runs: it brings the schema up to date
> (refusing anything that would lose data), marks the `0_init` baseline as applied, and from then
> on applies migrations normally. Back up first (`npm run backup`).

### Backups

```bash
npm run backup                              # local
docker compose exec web npm run backup      # Docker (writes to /data/backups on the volume)
```

Each backup is a folder `backups/<timestamp>/` with a consistent database snapshot (SQLite
`VACUUM INTO`, safe while running; `pg_dump` on Postgres), the uploaded images, and a manifest.
The newest 14 are kept (`BACKUP_KEEP`; location `BACKUP_DIR`). They live on the same disk as the
data — copy them somewhere else. To restore, stop the app, copy `db.sqlite` back over the database
file (or `pg_restore --clean -d "$DATABASE_URL" db.dump`) and `uploads/` back to `UPLOAD_DIR`.

### Environment

Generate real secrets for `.env`:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"   # SESSION_SECRET
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"   # TOKEN_ENCRYPTION_KEY
```

### Connecting a real Bluesky account

Create an **app password** in the Bluesky app (Settings → App Passwords), then on the **Accounts**
page connect with your handle (`you.bsky.social`) and that app password. Publishing, inbox sync,
and follower/post metrics are all live.

## Scheduler

The prototype auto-starts an in-process poll loop (via `src/instrumentation.ts`). Every 15 seconds it:

- publishes scheduled posts that are due;
- **retries failed networks automatically** — transient errors (network, 5xx, rate limits) retry
  after 5 and then 30 minutes (3 attempts total); permanent ones (missing video URL, disconnected
  account, …) don't, but can still be retried by hand;
- **syncs inboxes and metrics in the background** — inbox every 10 minutes
  (`INBOX_SYNC_INTERVAL_MS`), metrics every 6 hours (`METRICS_SYNC_INTERVAL_MS`); `0` disables.
  Sync failures show on the Accounts page.

All of this is claimed atomically in the database, so running several processes is safe. Scheduled
times are entered in the viewer's local timezone and stored as exact UTC instants. For a
production-style split, run the standalone worker instead:

```bash
ST_DISABLE_INLINE_WORKER=1 npm start   # web app without the inline poller
npm run worker                         # separate worker process
```

## Deployment & migration (Phase 6)

Run the whole app in a container on SQLite (home deployment) — no external services:

```bash
docker compose up --build          # http://localhost:3000, SQLite on a volume
```

Health check for orchestration: **`GET /api/health`** (200 ok / 503 degraded — reports DB
connectivity and config errors). Config is validated at startup — the app refuses to boot in
production with missing/example secrets.

To migrate to **Postgres + Redis** with a dedicated worker, see
[`docs/MIGRATION.md`](docs/MIGRATION.md):

```bash
# after switching the Prisma provider to postgresql (one line)
docker compose -f docker-compose.yml -f docker-compose.postgres.yml up --build
```

The adapter contract and app code are unchanged across the move.
