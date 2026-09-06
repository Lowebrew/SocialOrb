# SocialTroll — Project Plan

A self-hosted, multi-user web application for centrally managing social media presence
across **Facebook, Twitter/X, Instagram, Bluesky, and Reddit**.

> Status: Planning · Last updated: 2026-09-05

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

**Explicitly out of scope (for now):** public self-signup, billing/subscriptions, AI content
generation, ad-campaign management, LinkedIn. These are noted as future options.

**Added after the initial plan — YouTube, TikTok, Twitch (video/streaming).** These are *not*
text-feed networks, and the model reflects that honestly:
- **YouTube / TikTok** — "publishing" means uploading a **video file** (no text-only posts). Both
  are review-gated (Google verification / TikTok app audit). Comments + analytics are available;
  no public DM API. Currently stub adapters with real capabilities; live upload adapters are a
  follow-up (heavier + gated).
- **Twitch** — a **streaming platform with no feed posting at all** (`publish: false`); it's about
  chat, clips, and channel/stream analytics. It's a first-class network in the system but is
  excluded from the composer, since there's nothing to "post". Managed via the Helix API (stub).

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
socialtroll/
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

### Phase 0 — Foundations (scaffolding)
- Monorepo, Docker Compose (Postgres + Redis + web + worker), Prisma schema, Auth.js invite-only login.
- Adapter interface + `capabilities()`. CI, lint, migrations. Encrypted-token plumbing.

### Phase 1 — Vertical slice on Bluesky
- Connect a Bluesky account → compose → **publish now** → **schedule** → **inbox sync + reply** → **basic metrics**.
- This exercises every subsystem (auth, jobs, adapters, UI) against the easiest network.

### Phase 2 — Reddit
- Second adapter proves the abstraction holds. OAuth app, posting, comments/mentions, rate-limit handling.

### Phase 3 — Meta (Facebook + Instagram)
- **Start the Meta App Review + Business Verification early — it's the long pole (can take weeks),
  and DMs make it longer.**
- Pages posting, IG Business publishing, comments, Insights, **plus Messenger + IG Messaging DMs**
  (v1 requirement — request these scopes in the same review submission).

### Phase 4 — Twitter/X (post-only)
- **DECIDED: $0 budget → X ships as post/schedule only.** Implement publish on the free tier;
  disable inbox, DMs, and analytics via `capabilities()` so the UI grays them out cleanly.
- Revisit only if a budget for a paid X tier is approved later.

### Phase 5 — Cross-cutting polish
- Full content calendar with drag-reschedule, approval workflow, cross-account analytics dashboards, exports.

### Phase 6 — Migration to server
- Move Docker Compose to a VPS/server, swap local disk → object storage, real domain + TLS,
  managed Postgres/Redis (or the same containers), backups, and monitoring.

---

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
using them as SocialTroll's integration layer.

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
- **An optional AI layer on top of SocialTroll (Phase 5+).** Expose *SocialTroll's own* capabilities
  as an MCP server so users can drive it from Claude ("draft and schedule this post to Bluesky and
  the FB page for Thursday 9am"). A differentiator, not foundational.

## 11. Immediate next steps

1. Confirm this plan (or adjust scope — especially the X and DM decisions above).
2. Scaffold Phase 0: monorepo + Docker Compose + Prisma schema + Auth.js + adapter interface.
3. Register developer apps in parallel: **Bluesky** (instant), **Reddit** (minutes), **Meta** (start the slow review), **X** (after budget decision).
4. Build the Phase 1 Bluesky vertical slice as the reference implementation for all future adapters.
