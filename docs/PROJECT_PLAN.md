# SocialOrb — Project Plan

A self-hosted, multi-user web application for centrally managing social media presence
across **Facebook, Twitter/X, Instagram, Bluesky, and Reddit**.

> Status: everything buildable is done (Phases 0–7, plus added networks through LinkedIn). Remaining items are external: real-account testing, Meta App Review / Business Verification, Nextdoor partner access, TikTok audit, Google verification · Last updated: 2026-12-19

---

## 1. Goals & scope

**What we're building:** a single dashboard where a small team (3–10 known users) manages
several brands'/accounts' social presence across five networks.

**v1 capability pillars (all in scope):**

1. **Compose & schedule** — write once, publish now or schedule to one or many networks.
2. **Unified inbox / engagement** — read and reply to comments, mentions, and DMs in one place.
3. **Analytics & reporting** — reach, engagement, and follower metrics per network.
4. **Content calendar & approvals** — visual calendar, drafts, and an approval step before posts go live.

**Deployment path:** build and run at home (Docker on a home box), then migrate to a real
server with no code changes — only config/DNS/secrets differ.

**AI (added 2026-11):** optional AI assistance, drafts only: see §10. **Explicitly out of scope (for now):** public self-signup, billing/subscriptions, AI content
generation, ad-campaign management, LinkedIn reads (posting landed 2026-12-19 — see §1). These are noted as future options.

**Added after the initial plan — YouTube, TikTok, Twitch (video/streaming) and Nextdoor.** These
are *not* all text-feed networks, and the model reflects that honestly:
- **YouTube / TikTok** — "publishing" means uploading a **video**: the composer takes a public
  https:// video URL, which the server downloads (public hosts only — SSRF-guarded) and uploads.
  **Live when configured.** YouTube also syncs comments (with replies) and channel stats; TikTok has
  follower stats but no comment/DM API for posting apps. Both are review-gated: unverified YouTube
  projects upload private videos, unaudited TikTok apps post `SELF_ONLY`.
- **Twitch** — a **streaming platform with no feed posting at all** (`publish: false`), excluded from
  the composer. **Live when configured** for follower analytics, and chat @mentions + whispers reach
  the inbox over a real-time EventSub WebSocket (Twitch has no chat-history API).
- **Nextdoor** — stub adapter. Live posting needs Nextdoor's partner-gated **Publish API**.
- **LinkedIn** (added 2026-12-19) — **post-only**, like X's free tier. Full OAuth adapter
  (Authorization Code + PKCE, "Sign in with LinkedIn"), live when `LINKEDIN_CLIENT_ID`/`LINKEDIN_CLIENT_SECRET`
  are set; stub otherwise. Publishes text plus up to one image (alt text) via the Posts API
  (`POST /rest/posts`, version `202611`, scope `w_member_social`); images upload through the Images
  API. Reads (own posts, comments, inbox, analytics) stay off: LinkedIn gates them behind
  approval-required API products (Marketing / Community Management), so `capabilities()` disables
  inbox and analytics honestly. Image-only posts are rejected early (the API requires commentary).
  Member identity is the OpenID Connect `sub` (LinkedIn has no public usernames); posts go out as
  `urn:li:person:{sub}`. Tokens go through the token store — LinkedIn rotates refresh tokens.
  Commit `a88c6c8`; 10 unit tests against mocked LinkedIn responses.

---

## 2. The hard part first: platform API reality check

This is the single biggest risk to the project. Each network's API differs enormously in cost,
approval friction, and what's even *possible*. **Everything downstream (features, timeline, budget)
depends on this.** Treat every row below as "verify current terms before committing" — these
policies change often.

| Network | Post/schedule | Read inbox (comments/DM/mentions) | Analytics | Access friction | $ Cost |
|---|---|---|---|---|---|
| **Bluesky** (AT Protocol) | ✅ Easy | ✅ Easy | ⚠️ Limited native metrics | 🟢 None — open, app passwords/OAuth | Free |
| **Reddit** (OAuth API) | ✅ Yes | ✅ Comments/mentions/modmail | ⚠️ Basic (per-post karma, etc.) | 🟡 Register an app; rate limits | Free tier (rate-limited) |
| **Facebook Pages** (Meta Graph API) | ✅ Pages only (not personal profiles) | ✅ Comments; DMs via Messenger API | ✅ Page Insights | 🔴 App Review + Business Verification | Free API, high approval cost |
| **Instagram** (Graph API, Business/Creator) | ✅ Photos/video/reels/carousel | ⚠️ Comments yes; DMs need Messaging API approval | ✅ Insights | 🔴 Must be a Business/Creator acct linked to a FB Page + App Review | Free API, high approval cost |
| **Twitter / X** (X API v2) | ✅ Yes (free tier) | 🔴 Paid only → **excluded, $0 budget** | 🔴 Paid only → **excluded, $0 budget** | 🟡 App is easy | Free tier only (**post-only in v1**) |

### What this means concretely

- **Bluesky is the easy win.** Build here first — it validates the whole pipeline (compose →
  schedule → publish → read → reply → metrics) with zero gatekeeping. It de-risks the architecture.
- **Reddit is the second-easiest.** Free OAuth, generous enough for a small team, well-documented.
  Watch the rate limits (roughly ~100 requests/min per OAuth client — verify current numbers).
- **Facebook + Instagram are one integration, not two.** Both go through Meta's Graph API and both
  require a reviewed Meta app with **Business Verification** and per-permission **App Review**
  (screencasts, use-case justification, sometimes weeks of back-and-forth). Instagram publishing
  *requires* Business/Creator accounts linked to a Facebook Page — personal IG accounts can't be
  automated. **Personal Facebook profile posting is not available at all** — Pages only.
- **X/Twitter is post-only in v1 (DECIDED).** Budget for the X API is **$0**, so we use the free
  tier only — which is essentially **write-only** with tiny caps. Reading mentions/DMs and pulling
  analytics require a **paid tier**, so under a $0 budget **X has no inbox, no DMs, and no analytics**.
  X supports compose/schedule/publish only. The UI must reflect this via `capabilities()` (§4).

### Cross-cutting truths that shape the architecture

- **No unified API exists.** Every network gets its own adapter with its own auth, data shapes,
  rate limits, and quirks. Design for this from day one (see §5, adapter pattern).
- **OAuth tokens are long-lived secrets.** They must be encrypted at rest, refreshed on schedule,
  and revocable. This is the most security-sensitive part of the system.
- **Everything is rate-limited and eventually-consistent.** Scheduling, inbox sync, and analytics
  are all background jobs with retries and backoff — not synchronous request/response.

---

## 3. Recommended tech stack

Chosen for: one language across the stack, strong background-job story (scheduling + polling are
the core of this app), easy self-hosting, and a clean home→server migration.

| Layer | Choice | Why |
|---|---|---|
| Language | **TypeScript** everywhere | One mental model; shared types between API and UI |
| Frontend | **Next.js (React, App Router)** + Tailwind + shadcn/ui | Fast dashboard UI; SSR where useful; huge ecosystem |
| Backend API | **Next.js route handlers / server actions**, with a **separate worker process** | Simple to host as one app; workers handle async jobs |
| Jobs/queue | **BullMQ** on **Redis** | Scheduled publishing, inbox polling, analytics collection with retries/backoff |
| Database | **PostgreSQL** | Relational core (users, accounts, posts, threads, metrics) |
| ORM | **Prisma** | Type-safe schema + migrations |
| Auth | **Auth.js (NextAuth)** with invite-only email/password (or a self-hostable IdP later) | Small known user base; no public signup needed |
| Secrets/crypto | **libsodium / AES-GCM** app-layer encryption for platform tokens | Tokens encrypted at rest with a key from env/secrets manager |
| Packaging | **Docker + Docker Compose** | Identical stack at home and on the server; one-command bring-up |
| Reverse proxy/TLS | **Caddy** (or Traefik) | Automatic HTTPS — needed because every OAuth callback requires HTTPS |
| Observability | Structured logs (pino) + a lightweight metrics endpoint | Debug rate-limit and job failures |

**Notable alternative:** if analytics grows heavy, a small **Python** service (FastAPI) for data
crunching could sit behind the same queue. Not needed for v1 — keep it TS-only until proven otherwise.

Repo layout (monorepo):

```
socialorb/
├─ apps/
│  ├─ web/          # Next.js dashboard + API route handlers
│  └─ worker/       # BullMQ workers (publish, inbox-sync, analytics-sync, token-refresh)
├─ packages/
│  ├─ adapters/     # one module per network (bluesky, reddit, meta, x) behind a shared interface
│  ├─ db/           # Prisma schema, client, migrations
│  ├─ core/         # domain logic: scheduling, approval workflow, inbox normalization
│  └─ shared/       # shared types, crypto, config
├─ docker-compose.yml
└─ docs/
```

---

## 4. Architecture overview

```
┌──────────────┐     HTTPS      ┌───────────────────────────┐
│   Browser    │ ─────────────▶ │  Next.js web (UI + API)   │
│  (dashboard) │ ◀───────────── │  auth, CRUD, OAuth flows  │
└──────────────┘                └────────────┬──────────────┘
                                              │ enqueue jobs / read data
                                    ┌─────────▼─────────┐   ┌──────────────┐
                                    │   PostgreSQL      │   │    Redis     │
                                    │ users, accounts,  │   │  BullMQ queue│
                                    │ posts, threads,   │   └──────┬───────┘
                                    │ metrics, tokens*  │          │
                                    └─────────▲─────────┘          │ consume
                                              │        ┌───────────▼────────────┐
                                              │        │      Worker process     │
                                              └────────│  publish / inbox-sync / │
                                                       │  analytics / token-     │
                                                       │  refresh jobs           │
                                                       └───────────┬─────────────┘
                                                                   │ via adapters
                              ┌────────────────────────────────────┼───────────────────────┐
                              ▼            ▼            ▼            ▼            ▼
                          Bluesky      Reddit       Meta Graph   Meta Graph    X API v2
                         (AT Proto)   (OAuth)      (Facebook)   (Instagram)   (paid)

* platform tokens stored encrypted at rest (AES-GCM), key from secrets/env
```

**The adapter interface** is the heart of the design. Every network implements the same contract so
the core app never special-cases a platform in business logic:

```ts
interface SocialAdapter {
  publish(account, draft): Promise<PublishResult>;      // create post
  fetchInbox(account, since): Promise<InboxItem[]>;      // comments/mentions/DMs, normalized
  reply(account, item, body): Promise<ReplyResult>;
  fetchMetrics(account, range): Promise<Metric[]>;       // normalized metrics
  refreshAuth(account): Promise<Tokens>;                 // token refresh
  capabilities(): Capabilities;                          // what this network can/can't do
}
```

`capabilities()` lets the UI gray out what a network doesn't support (e.g. "X inbox unavailable on
current plan", "IG requires Business account") instead of failing at runtime.

---

## 5. Core data model (first pass)

- **User** — a team member (invite-only). Has a role.
- **Workspace / Brand** — a grouping of social accounts a user manages (supports agency use).
- **SocialAccount** — a connected network account: `{ network, externalId, displayName, encryptedTokens, capabilities, status }`.
- **Post** — a piece of content: `{ body, media[], status(draft|pending_approval|scheduled|published|failed), scheduledAt }`.
- **PostTarget** — join of Post → SocialAccount, with per-network result: `{ externalPostId, publishedAt, error }` (one post fans out to many networks, each tracked separately).
- **Approval** — `{ postId, requestedBy, decidedBy, status, note }`.
- **InboxThread** / **InboxItem** — normalized comments/mentions/DMs across networks, linked to the source account and (where possible) the originating post.
- **Metric** — normalized time-series datapoint: `{ accountId, postId?, kind, value, capturedAt }`.
- **JobLog / AuditLog** — background job outcomes and user actions (who published/approved what).

---

## 6. Feature breakdown

### Pillar 1 — Compose & schedule
- Composer with per-network previews and character/media limits enforced from `capabilities()`.
- "Publish now" and "schedule for later"; scheduling = a delayed BullMQ job.
- Fan-out to multiple networks; each `PostTarget` succeeds/fails independently with retry.
- Media handling: upload, store (local disk in home phase, object storage after migration), and
  per-network transcoding rules (e.g. IG aspect ratios, X/Bluesky size limits).

### Pillar 2 — Unified inbox / engagement (incl. DMs — DECIDED for v1)
- Periodic `inbox-sync` jobs per account pull new comments/mentions/**DMs**, normalized into `InboxItem`.
- Single threaded view; reply inline (routes back through the correct adapter).
- **DM coverage in v1** (all free except X):
  - **Bluesky** — chat/DM API. ✅
  - **Reddit** — private messages + modmail. ✅
  - **Facebook** — Messenger API (extra App Review scope). ✅ *(gated on approval)*
  - **Instagram** — IG Messaging API (extra App Review scope; Business/Creator only). ✅ *(gated on approval)*
  - **X** — ❌ not available on the $0 free tier (paid only).
- `capabilities()` surfaces per-network limits (X inbox/DM off; Meta DMs pending approval).
- Assign/triage: mark read, assign to a teammate, resolve.
- **Note:** requesting DM scopes materially increases the Meta App Review burden — factor into Phase 3.

### Pillar 3 — Analytics & reporting
- `analytics-sync` jobs collect metrics on a schedule into the `Metric` time-series.
- Per-account and cross-account dashboards: reach, engagement, follower growth, top posts.
- Export (CSV/PDF) later. Normalize honestly — some networks expose far less than others.

### Pillar 4 — Content calendar & approvals
- Calendar view of scheduled/published posts across all accounts (drag to reschedule).
- Approval workflow: draft → `pending_approval` → approved → `scheduled`. Roles decide who can approve.
- Audit trail of who created/approved/published each post.

---

## 7. Security & compliance

- **Token encryption at rest** (AES-GCM), key sourced from env/secrets manager — never in the DB in plaintext, never in logs.
- **HTTPS everywhere** — OAuth callbacks require it even at home (Caddy auto-TLS, or a tunnel).
- **Least-privilege OAuth scopes** — request only what each pillar needs; easier App Review too.
- **Per-network platform policy compliance** — each has developer terms governing automation,
  data retention, and rate limits. Read them; they constrain the product (e.g. data deletion on disconnect).
- **Role-based access control** — admin / editor / approver / viewer.
- **Audit logging** — every publish, reply, and approval is attributable.
- **Home-phase caveat:** exposing OAuth callbacks from a home network needs a tunnel
  (Cloudflare Tunnel / Tailscale Funnel) or port-forwarding + dynamic DNS. Plan for this early —
  you can't complete most OAuth setups against `localhost` for the reviewed platforms.

---

## 8. Phased roadmap

Each phase is shippable and de-risks the next. **Bluesky first, on purpose** — it proves the entire
pipeline end-to-end before touching the gatekept platforms.

Legend: ✅ done · 🟡 partial · ⬜ not started. "Live when configured" = the real API adapter runs once
that network's OAuth credentials are set; otherwise a stub with honest capabilities keeps the app
usable. Live adapters are verified against mocked APIs; each still needs a first real-account test.

### Phase 0 — Foundations ✅ (with deliberate deviations)
- ✅ Prisma schema, invite-only login, adapter interface + `capabilities()`, encrypted tokens (AES-256-GCM).
- ✅ Docker Compose (SQLite on a volume) + a Postgres/Redis override; `/api/health`.
- 🟡 Deviations from §3: single Next.js app instead of a monorepo; a minimal signed-JWT session
  instead of Auth.js; a DB poller instead of BullMQ (work is claimed atomically, so multiple
  workers are safe); plain CSS instead of Tailwind/shadcn.
- ✅ CI (GitHub Actions): typecheck, lint, migration drift check, unit + integration tests, build.
- ✅ Lint: ESLint 9 flat config with Next's core-web-vitals + TypeScript rules, zero warnings.

### Phase 1 — Vertical slice on Bluesky ✅
- ✅ Connect (app password) → compose → publish now / schedule → inbox sync + threaded replies → metrics.
- ✅ Session reuse (avoids login rate limits); clickable links/mentions/tags; image embeds.
- ✅ Bluesky chat (DMs): conversations active in the last 7 days sync into the inbox via the
  chat proxy (`did:web:api.bsky.chat`); replies go to the conversation. Needs an app password
  with DM access, and without it replies/mentions still sync and Accounts explains the fix.
- ✅ AT Protocol OAuth ("Sign in with Bluesky") alongside app passwords: confidential client
  (private_key_jwt, DPoP), metadata + JWKS endpoints, chat scope included, state/sessions
  encrypted in the DB, refresh serialized across processes with a DB lock (refresh tokens are
  single-use), revoked on disconnect when no other workspace uses the account.

### Phase 2 — Reddit ✅
- ✅ OAuth, text posts (subreddit + title), comments/mentions/private messages, replies, karma.
- ✅ Image posts: upload lease (/api/media/asset.json) + S3; one image = image post (post id via
  Reddit's websocket, falling back to the newest submissions), 2–20 = gallery. No new scopes.
- ✅ Rate-limit handling: tracks Reddit's per-app budget from `X-Ratelimit-*` headers, waits out
  short resets, fails fast (transient, so publishing retries) on long ones or a 429; access tokens
  cached until expiry instead of a token exchange per call.

### Phase 3 — Meta (Facebook + Instagram) 🟡
- ✅ OAuth discovering Pages + linked IG Business accounts; Page posts incl. multi-photo; IG image
  posts and carousels; comment inbox + replies; Insights.
- ✅ Messenger + IG DMs: `/me/conversations?platform=messenger|instagram` with the Page token,
  grouped by conversation; replies via `/me/messages` (24 h window, then the HUMAN_AGENT tag if
  granted). Without the messaging permissions, comments still sync and Accounts explains why.
- ⬜ Meta App Review / Business Verification (external, long pole: needs you).

### Phase 4 — Twitter/X (post-only) ✅
- ✅ OAuth 2.0 PKCE, text posts, token refresh with rotated-refresh-token persistence.
- ✅ Up to 4 images per post with alt text (`POST /2/media/upload` + `/2/media/metadata`, scope
  `media.write`; accounts connected earlier reconnect once). Inbox/analytics stay off on the $0 tier.

### Phase 5 — Cross-cutting polish ✅
- ✅ Approval workflow (request / approve / reject) with audit log; RBAC (admin/editor/approver/viewer).
- ✅ Calendar with month navigation and drag-to-reschedule, in the viewer's timezone.
- ✅ Approval notes (rejection reasons) shown on the post and in the editor.
- ✅ Multi-workspace data isolation (every query scoped to the caller's workspace).
- ✅ Analytics dashboard with history, per-post engagement, top posts and CSV export.
- ✅ Audit-log viewer (admins, per workspace, filter by type).
- ✅ Views per post where the network reports them: YouTube (view count), Facebook (`post_media_view`,
  which replaced post impressions in Nov 2025), Instagram (`views`, which replaced impressions;
  needs `instagram_manage_insights`, so Instagram accounts connected earlier reconnect once for views).
  Not available: Bluesky, Reddit, X free tier (APIs don't expose them); TikTok needs the extra
  `video.list` scope (left out so connecting doesn't depend on it). Graph API moved to v25.0.

### Phase 6 — Migration to server ✅
- ✅ Standalone image, standalone worker, config validation, health check, Postgres compose override.
- ✅ Versioned migrations (`prisma/migrations`, `npm run db:migrate`; older `db push` databases
  are baselined automatically once). Postgres needs its own baseline (docs/MIGRATION.md).
- ✅ Backups: `npm run backup` — consistent DB snapshot + uploads, retention.
- ✅ Object storage: any S3-compatible bucket (aws4fetch SigV4 client). Images with
  `MEDIA_STORAGE=s3` (still served through the access-checked route; local fallback while
  migrating; `npm run media:to-s3`). Backups shipped to `backups/<timestamp>/` with remote retention;
  `npm run backup:fetch` to restore.
- ✅ Structured logging: `LOG_FORMAT=json` for the scheduler, worker, sync, notifications, config.
- ✅ Optional Tailscale add-on (`docker-compose.tailscale.yml`): a pinned Tailscale container serves
  the app at `https://<name>.<tailnet>.ts.net` with a real certificate and no published ports;
  `TAILSCALE_MODE=funnel` makes it public for Instagram image fetches and Sign in with Bluesky.
- Not planned: Redis/BullMQ. The DB poller claims work atomically and scales across workers;
  revisit only if job volume outgrows it.

### Phase 7 — Completeness & hardening (added after the code review) ✅
Work through these in order; each group ships on its own.

1. ✅ **Correctness** — scheduling in the viewer's timezone (exact UTC instants, no past times), X
   token refresh, honest DM flags, Bluesky session reuse, soft-disconnect that keeps post history.
2. ✅ **Background work** — automatic retries with backoff for transient publish failures (5 min,
   30 min; 3 attempts), background inbox (10 min) and metrics (6 h) sync, sync errors on Accounts.
3. ✅ **Images** — uploads to local disk, normalised (rotated, EXIF/GPS stripped, ≤2048px JPEG);
   Bluesky, Facebook, Instagram (needs `PUBLIC_BASE_URL`), X and Reddit.
4. ✅ **Post management** — drafts, edit (draft / scheduled / pending / failed; images kept, removed
   or added), unschedule, delete (published posts: approvers/admins only, stays live on networks),
   drag-to-reschedule, rejection notes. Editing approved content requires re-approval unless the
   editor can approve.
5. ✅ **Analytics history** — follower time series (daily, 7–365 days) with charts and change over
   the range; per-post engagement refreshed by the metrics sync for 30 days after posting (Bluesky,
   Reddit, Facebook, Instagram, YouTube; not X free tier or TikTok); top posts; CSV export.
6. ✅ **Production basics** — CI on every push/PR (typecheck, migration drift, unit tests,
   integration tests, build); versioned migrations with automatic one-time baselining of
   `db push` databases; committed integration suite (server actions, scheduler, analytics,
   export) against a throwaway DB per file; `npm run backup` with retention.
7. ✅ **Passwords & audit** — forced change of temporary passwords (seed, invites, resets),
   self-service change, admin reset, session revocation via a per-user session version, sign-out
   route for revoked cookies (fixes a login redirect loop), workspace-scoped audit log viewer.
8. ✅ **Inbox triage & notifications** — assign (members only), resolve/reopen, replying resolves,
   view/network/kind filters with counts; sidebar badges for your assigned items and pending
   approvals. Existing replied items backfilled as resolved.
   ✅ Conversations: messages carry a `threadKey` (Bluesky DMs by conversation, Reddit PMs by
   message thread, comment replies by post + author on Bluesky/Reddit/Facebook/Instagram/YouTube);
   the inbox lists threads with their history; assign/resolve/reopen/read apply per thread;
   replies answer the newest message; new messages inherit the assignee and reopen the thread;
   badges count conversations.
9. ✅ **Workspaces** — sidebar switcher (active workspace cookie, membership-checked on every
   request), admins create workspaces and become their admin, rename, inviting an existing account
   adds a membership; roles per workspace. (Deleting a workspace is intentionally not offered.)

10. ✅ **Email notifications** — optional SMTP (nodemailer). Assignment → assignee; approval
   request → approvers/admins; approved/rejected (with note) → author; final publish failure →
   author. Never about your own actions; per-user preferences on a new Settings page with a test
   email. Durable outbox delivered by the background tick, atomically claimed, retried with backoff
   (1 min → 6 h, 6 attempts). Off (nothing queued) when SMTP_HOST is empty.

✅ Twitch chat via EventSub WebSocket: one connection per Twitch account in the background process;
@mentions of the channel, replies to it and whispers go to the inbox in real time; replies go back
as chat replies / whispers (new chat + whisper scopes: reconnect once).

Security work already done: workspace isolation on every page/action, OAuth state bound to the
initiating user + workspace, admin-only connects, atomic publish claims, login throttling,
SSRF-guarded video downloads, session revocation. ✅ Closed the three known gaps: video downloads
check addresses inside the connection's own DNS lookup (no rebinding window); the per-IP sign-in
limit only trusts `X-Forwarded-For` entries appended by the configured proxies
(`TRUSTED_PROXY_HOPS`); uploaded images are private (workspace members by session, networks via
signed links that expire after 24 h). Dependency audit (2026-11-27): Next.js 15.5.29 (fixes the image-optimizer
RCE, server-action DoS and cache-poisoning advisories), sharp 0.35.5 (librsvg), and uploads are
sniffed by magic bytes so only JPEG/PNG/WebP/GIF reach a decoder; build/CLI-only packages pinned via
npm overrides (postcss, source-map-js, effect, deepmerge-ts). Remaining: zod 3 inside `@atproto/*`
(no patched 3.x; it only validates Bluesky API responses), which clears when atproto moves to zod 4.

### Added after Phase 7 — LinkedIn (post-only) ✅ (2026-12-19)
- ✅ Live adapter, OAuth routes, stub and 10 unit tests (commit `a88c6c8`): text plus up to one
  image via the Posts API; inbox/analytics off because LinkedIn gates reads behind approval-gated
  API products. Details in §1 ("Added after the initial plan").

## 9. Risks & open questions

| Risk / question | Impact | Handling |
|---|---|---|
| **X API cost** | ~~High~~ **Resolved** | $0 budget → X is post-only; no inbox/DM/analytics on X |
| **DMs increase Meta App Review scope** | High | DMs are in v1 → request Messenger + IG Messaging scopes; expect longer Phase 3 review |
| **Meta App Review delay/rejection** | High | Start Phase 3 review paperwork during Phase 1; keep non-DM scopes minimal |
| **IG requires Business/Creator + FB Page** | Medium | Document as a hard onboarding requirement for users |
| **Home OAuth callbacks need public HTTPS** | Medium | Set up a tunnel (Cloudflare/Tailscale) in Phase 0 |
| **Rate limits across all networks** | Medium | Central rate-limit + backoff in the job layer, per-network config |
| **Platform ToS changes** | Ongoing | Adapters isolate churn; revisit the §2 matrix quarterly |
| **Media/transcoding per network** | Medium | Normalize in the composer using `capabilities()` limits |

**Decisions locked in:**
1. ~~X budget~~ → **$0. X ships post-only** (no inbox, DMs, or analytics on X).
2. ~~DMs in v1?~~ → **Yes.** DMs for Bluesky, Reddit, Facebook, Instagram (X excluded). Adds Meta review scope.

**Still open (not blocking; needed after Bluesky):**
3. **Which specific accounts/brands** will be onboarded first (drives adapter priority after Bluesky)?

---

## 10. MCP servers — how they fit

There is a large ecosystem of community **Model Context Protocol (MCP)** servers for these networks
(abundant for Bluesky, several for X and Meta/Instagram, plus multi-platform ones). We evaluated
using them as SocialOrb's integration layer.

**Decision: build the core on direct-API adapters (§4), not on MCP servers.** MCP servers are
designed for an *AI assistant to talk to a network via natural language* — they are single-account
(credentials in env), don't handle multi-user encrypted token stores / OAuth refresh, and don't
solve our hard parts (scheduling, rate-limit orchestration, approvals, normalized inbox/metrics).
Wrapping the backend in an LLM-oriented protocol adds a translation layer we don't want in the
critical posting path, and depending on unmaintained repos there is a reliability risk. Notably,
MCP does **not** avoid the two real gates: X still needs the paid API, Meta still needs App Review.

**Where MCP still earns a place:**
- **Reference implementations (use now).** Community servers are worked examples of exactly which
  endpoints/payloads each network needs — read them to cut per-adapter research time. Notable:
  Bluesky (`semioz/bluesky-mcp`, `brianellin/bsky-mcp-server`), Meta/IG (`mcpware/instagram-mcp`,
  `AleemHaider/instagram-mcp`, `jordanburke/meta-graph-api-mcp-server`), X (`crazyrabbitLTC/mcp-twitter-server`),
  multi-platform (`tayler-id/social-media-mcp`).
- **An optional AI layer on top of SocialOrb.** Expose *SocialOrb's own* capabilities as an MCP
  server so users can drive it from Claude ("draft a post for Bluesky and the FB page for Thursday
  9am"). A differentiator, not foundational.

**AI integration plan (decided 2026-11-29).** Off by default (operator `MCP_ENABLED`, then a
per-workspace admin switch). **AI only ever drafts:** it can create and edit drafts, submit them for
approval and suggest inbox replies; people publish, schedule, approve and send. The limit is enforced
in the post service (`Actor.via = "ai"`), not per tool. Stages:

1. ✅ Shared post and inbox services, independent of the web layer.
2. ✅ MCP endpoint (`/api/mcp`) with personal access tokens: hashed, expiring, revocable, re-checked
   on every request against the owner's current role, password and workspace membership.
3. ⬜ OAuth sign-in so the Claude web, desktop and mobile apps can connect (they need OAuth; a static
   header is a limited beta there). Needs a public https address.
4. ⬜ AI features inside SocialOrb: writing help, reply suggestions, image alt text, analytics
   summaries. Claude first (official SDK), behind a provider interface; per-workspace daily limit.

## 11. Roadmap status and next steps (2026-12-19)

Everything buildable on the roadmap is done. What remains needs you or the networks (see
"What's left" below).

### Shipped in the final push

| Commit | What |
|---|---|
| `b12b669` | Email notifications (assignments, approvals, post results) with a Settings page and test email |
| `495b1b4` | **Security:** Next.js 15.5.29 (fixes the critical image-optimizer remote-code-execution advisory, plus a server-action DoS and cache poisoning), sharp 0.35.5; uploads checked by magic bytes so an SVG never reaches the image decoder |
| `0c5c463` | Reddit rate-limit handling; access tokens cached instead of exchanged on every call |
| `6c3b0e3` | Per-post views from Facebook (`post_media_view`) and Instagram (`views`); Meta Graph API moved from v21.0 (past its support window) to v25.0 |
| `b77a276` | S3-compatible storage (AWS S3, R2, B2, MinIO): images optionally in a bucket, backups shipped off-box with retention, `npm run backup:fetch`, `LOG_FORMAT=json` |
| `12504c9` | Messenger and Instagram DMs in the inbox (live once Meta approves the messaging permissions) |
| `d820843` | Twitch chat @mentions and whispers arrive in the inbox live (EventSub WebSocket); replies go back as chat replies or whispers |
| `26f5082` | "Sign in with Bluesky" (AT Protocol OAuth) alongside app passwords |

### Shipped after the final push (2026-12)

| Commit | What |
|---|---|
| `0a84852` | **Postgres override hardening** (public-repo security follow-up): `POSTGRES_PASSWORD` is now required from `.env` — the hardcoded default password is gone and `docker compose` refuses to start without it; `.env.example` and `docs/MIGRATION.md` updated |
| `a88c6c8` | **LinkedIn (post-only)**: live OAuth adapter (Authorization Code + PKCE), text plus up to one image via the Posts API, stub + 10 unit tests, README/`.env.example` wiring |

### After updating the server

- Pull and restart. The new database migrations apply themselves on container start.
- **Reconnect Twitch once**, to grant chat and whisper access. Until then the Accounts page says so.
- **Reconnect Instagram once**, to grant `instagram_manage_insights` for view counts. Likes and
  comments keep working meanwhile.
- Optional:
  - `SMTP_*` in `.env` turns on email notifications.
  - `S3_*` in `.env` turns on off-box backups, and `MEDIA_STORAGE=s3` keeps images in the bucket.
  - `npm run bluesky:oauth-key` plus an https `PUBLIC_BASE_URL` turns on Sign in with Bluesky.

### Verification status

Every new integration is covered by tests against faithful fakes of the network APIs: unit tests,
integration tests, and checks against the production build. **None has yet run against real
accounts.** Reddit's image upload is undocumented; the flow follows PRAW, the main Reddit API
library. Each integration's real test is a first post or message with your accounts.

### Known advisory

zod 3 (memory exhaustion on oversized constrained collections, high severity) remains inside every
`@atproto/*` package. No patched zod 3 exists. In this app zod only validates responses from Bluesky
servers, so the practical risk is low. It clears when the atproto libraries move to zod 4. Other
build-time and CLI-only advisories are pinned to patched versions with npm overrides.

### Deliberately not built

- **Redis/BullMQ.** The database poller claims work atomically and is already safe across several
  workers. Revisit only if job volume outgrows it.
- **TikTok view counts.** They need the extra `video.list` scope, and requesting it could break
  connecting TikTok for apps not approved for it.
- **Phase 0 deviations** (single Next.js app instead of a monorepo, a minimal session layer instead
  of Auth.js). These were deliberate choices.

### What's left (needs you or the networks), in order

1. **Real-account testing**, quickest first:
   - Bluesky: about 2 minutes with an app password.
   - Reddit, X, YouTube, Twitch and LinkedIn: minutes each to register a developer app
     (LinkedIn: free app with the "Share on LinkedIn" product).
2. **Meta App Review + Business Verification.** This gates Facebook/Instagram publishing to real
   Pages, Messenger/Instagram DMs (`pages_messaging`, `instagram_manage_messages`) and Instagram
   views (`instagram_manage_insights`). It takes the longest, so start early.
3. **A public https address** (tunnel or domain). OAuth callbacks need it, as do Instagram image
   fetches (`PUBLIC_BASE_URL`) and Sign in with Bluesky. The Tailscale add-on is the quickest way
   (`TAILSCALE_MODE=serve` for tailnet-only, `funnel` for public).
4. **TikTok's audit** (posts stay private until then) and **Google's verification** (YouTube uploads
   stay private until then).
5. **Nextdoor partner access** to its Publish API. Nextdoor stays a placeholder until then.

### Sources checked for the final push

- Meta impressions → views: [Page Insights API updates (Aug 2025)](https://developers.facebook.com/blog/post/2025/08/15/page-insights-api-updates/),
  [deprecated Page metrics](https://developers.facebook.com/documentation/pages-api/platforminsights/page/deprecated-metrics),
  [Graph API v25](https://developers.facebook.com/blog/post/2026/02/18/introducing-graph-api-v25-and-marketing-api-v25),
  [Social Media Today](https://www.socialmediatoday.com/news/meta-deprecates-impressions-in-favor-of-views-api/757958/)
- Instagram views: [Instagram Media Insights](https://developers.facebook.com/docs/instagram-platform/reference/instagram-media/insights/),
  [Graph API v22 changelog](https://developers.facebook.com/docs/graph-api/changelog/version22.0)
- TikTok view counts: [Query Videos (v2)](https://developers.tiktok.com/doc/tiktok-api-v2-video-query/)
- Messenger and Instagram messaging (24-hour window, human-agent tag):
  [Messenger Send API](https://developers.facebook.com/docs/messenger-platform/send-messages),
  [Instagram: send a message](https://developers.facebook.com/docs/messenger-platform/instagram/features/send-message),
  [messaging policy](https://developers.facebook.com/docs/messenger-platform/policy/policy-overview)
- Reddit image upload flow: PRAW source (`praw/models/reddit/subreddit/subreddit.py`, `praw/models/media.py`)
