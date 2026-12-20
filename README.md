# 🔮 SocialOrb

Self-hosted social media management for a small team. Write a post once and publish or schedule
it to **Bluesky, Reddit, Facebook, Instagram, X, LinkedIn, YouTube, TikTok** (and Nextdoor, once you have
access). Run an approval workflow, plan on a calendar, work one **unified inbox**, and track
**analytics**, across several brands, each in its own workspace.

It runs at home on one machine (Docker + SQLite, no other services) and moves to a server later
with only configuration changes.

![SocialOrb dashboard: stats, recent posts across networks, and quick actions](docs/screenshots/dashboard.png)

<table>
  <tr>
    <td><img src="docs/screenshots/inbox.png" alt="Unified inbox: comments, mentions and DMs grouped into conversations, with assignees"></td>
    <td><img src="docs/screenshots/analytics.png" alt="Analytics: follower history per account, totals and change over the range"></td>
  </tr>
  <tr>
    <td align="center"><b>Unified inbox</b>: conversations from every network, assigned and resolved as a team</td>
    <td align="center"><b>Analytics</b>: follower history, interactions and top posts, with CSV export</td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/calendar.png" alt="Calendar: scheduled and published posts by day, drag to reschedule"></td>
    <td><img src="docs/screenshots/posts.png" alt="Posts and approvals: per-network delivery status, approve or reject with a note"></td>
  </tr>
  <tr>
    <td align="center"><b>Calendar</b>: drag a post to another day to reschedule it</td>
    <td align="center"><b>Posts & approvals</b>: delivery status per network, approve or reject with a note</td>
  </tr>
</table>

<sub>Screenshots use invented demo data. <a href="docs/screenshots/README.md">See every screen with a description</a>, including the composer, accounts and settings.</sub>

- [What it does](#what-it-does) · [Networks](#network-support)
- [Deploy](#deploy-docker) · [Connect networks](#connect-networks) · [Run it day to day](#operate-it)
- [How to use it](#how-to-use-it) · [AI assistants](#ai-assistants-mcp) · [Configuration](#configuration-reference)
- [Development](#development) · [Status & roadmap](#status--roadmap) · [License](#license)

---

## What it does

| Area | What you get |
|---|---|
| **Compose & schedule** | One composer for every network, with per-network character and image limits enforced live. Publish now, schedule in your local time, request approval, or save a draft. Up to 10 images per post (auto-rotated, location data stripped, resized), with alt text. Video URLs for YouTube and TikTok. |
| **Posts & approvals** | Every post with its delivery status per network. Approve, or reject with a reason. Edit anything that hasn't gone out yet, unschedule, delete, or retry failures. Failed networks also **retry automatically** (after 5 and then 30 minutes). |
| **Calendar** | Month view in your timezone. **Drag** a scheduled post to another day to move it. |
| **Inbox** | Comments, mentions and DMs from every network, grouped into **conversations** and synced in the background. **Assign** conversations to teammates, reply in place (replying resolves it), filter by open, mine, unassigned or resolved. |
| **Analytics** | Follower history per account (7–365 days), posts published, and **per-post engagement** (likes, replies, reposts, views) with a top-posts ranking. CSV export. |
| **Team** | Invite-only accounts with roles per workspace (viewer, editor, approver, admin), **workspaces** per brand or client, an audit log, forced change of temporary passwords, and sign-out-everywhere on a password change. Optional **email notifications** for assignments, approvals and post results. |
| **Security** | Platform tokens encrypted at rest (AES-256-GCM), strict workspace isolation, login throttling, OAuth state bound to the user who started it, SSRF-guarded video downloads (checked at connect time, so DNS rebinding can't slip past), private images (members only; networks get signed links that expire). |

## Network support

Every network works out of the box as a **placeholder**: it behaves like the real network (same
limits, same capabilities) but doesn't actually post. It becomes **live** once you add that
network's developer credentials to `.env`. The Accounts page shows which mode each one is in.

| Network | Connect with | Publish | Inbox | Analytics | To go live |
|---|---|---|---|---|---|
| **Bluesky** | Sign in with Bluesky (OAuth) or an app password | text, links/mentions/tags, up to 4 images | replies, mentions, DMs | followers, posts, per-post likes/replies/reposts | nothing: live by default |
| **Reddit** | OAuth | text, image or gallery (up to 20 images); subreddit + title | comments, mentions, private messages | karma, per-post score/comments | `REDDIT_*` (free app, minutes) |
| **Facebook** (Pages) | OAuth via Meta | text, single or multi-photo posts | comments, Messenger DMs* | followers, per-post reactions/comments/shares/views | `FACEBOOK_*` plus Meta **App Review** and Business Verification |
| **Instagram** (Business/Creator) | same Meta connection | image or carousel (no text-only posts) | comments, DMs* | followers, posts, per-post likes/comments/views | as Facebook, plus `PUBLIC_BASE_URL` |
| **X** | OAuth | text + up to 4 images | none on the free tier | none on the free tier | `X_*` (free tier, write-only) |
| **YouTube** | Google OAuth | video upload from a URL | comments, with replies | subscribers, videos, per-video views/likes/comments | `YOUTUBE_*` (uploads stay private until Google verifies the app) |
| **TikTok** | OAuth | video upload from a URL | none (no API) | followers, videos | `TIKTOK_*` (posts are private until TikTok audits your app) |
| **Twitch** | OAuth | none: streaming platform, no feed posts | chat @mentions and whispers, live (reconnect once for chat access) | followers | `TWITCH_*` |
| **LinkedIn** | OAuth | text plus up to 1 image (alt text) | none (approval-gated API) | none (approval-gated API) | `LINKEDIN_*` (free app, "Share on LinkedIn") |
| **Nextdoor** | none yet: placeholder only | simulated | simulated | none | partner access to Nextdoor's Publish API |

\* Facebook and Instagram DMs work once Meta approves the app's messaging permissions (App Review);
until then comments sync and the Accounts page says so. Meta allows DM replies within 24 hours of
the customer's last message.

Live adapters have been verified against the networks' documented APIs with mocked responses.
Do a first real-account test for each network before relying on it.

---

## Deploy (Docker)

The default deployment is one container with SQLite on a Docker volume. Background jobs (scheduled
posts, retries, inbox and metrics sync) run inside the same container. Postgres is optional (see
[Moving to Postgres](#moving-to-postgres)).

### 1. Prerequisites

- Docker with Compose v2, on any always-on machine (home server, NAS, VPS).
- A **public HTTPS address** if you'll connect anything other than Bluesky, because every OAuth
  provider redirects back to it. At home, use a tunnel such as
  [Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/)
  or [Tailscale Funnel](https://tailscale.com/kb/1223/funnel), or a reverse proxy with automatic TLS
  such as [Caddy](https://caddyserver.com/). Instagram also needs it to fetch post images.
  SocialOrb ships an optional Tailscale add-on that does this for you: see
  [Private access with Tailscale](#private-access-with-tailscale-optional).

### 2. Configure

```bash
git clone https://github.com/Lowebrew/SocialOrb.git socialorb && cd socialorb
cp .env.example .env
```

Edit `.env` and set at least:

| Setting | Value |
|---|---|
| `SESSION_SECRET` | output of `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"` |
| `TOKEN_ENCRYPTION_KEY` | another value from the same command. **The example value is public, and the app refuses to start in production with it.** |
| `SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD` | your first admin login (you'll be made to change the password at first sign-in) |
| `PUBLIC_BASE_URL` | your public address, e.g. `https://social.example.com` (needed for Instagram) |
| `*_REDIRECT_URI` | for each network you'll connect: `https://<your address>/api/oauth/<network>/callback` |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM` | optional: an SMTP server for email notifications (see [Email notifications](#email-notifications)) |

No Docker? `openssl rand -base64 32` generates the same kind of secret.

> **Keep `TOKEN_ENCRYPTION_KEY` safe and unchanged.** It decrypts every connected account's tokens.
> If you lose or change it, every network has to be reconnected.

### 3. Start

```bash
docker compose up -d --build
```

On start the container applies database migrations, creates the admin from `SEED_ADMIN_*` (only
if it doesn't exist yet), and serves the app on port **3000**. Point your tunnel or reverse proxy
at `http://<machine>:3000`. Example Caddyfile:

```
social.example.com {
    reverse_proxy localhost:3000
}
```

Check it's up with `GET /api/health`: 200 means OK, 503 means the database or config has a
problem. Logs: `docker compose logs -f web`.

### 4. First sign-in

1. Open your address and sign in with `SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD`.
2. Choose your own password when asked.
3. **Team**: rename the workspace (e.g. your brand) and invite your teammates (see [Roles](#roles)).
4. **Accounts**: connect your networks (next section).

### Private access with Tailscale (optional)

Instead of opening ports or running a separate tunnel, run SocialOrb with a Tailscale container
next to it. Your team reaches it at `https://socialorb.<your-tailnet>.ts.net` from any device
signed in to your [tailnet](https://tailscale.com/kb/1136/tailnet), with a real HTTPS certificate,
and nothing is exposed on your router. Needs **Docker Compose 2.24 or newer** (`docker compose
version`), and a free or paid Tailscale account.

1. In the [Tailscale admin console](https://login.tailscale.com/admin):
   - On **DNS**, enable **MagicDNS** and **HTTPS Certificates**.
   - On **Access controls**, let the app's tag exist (add this to the policy file):
     ```json
     "tagOwners": {
       "tag:socialorb": ["autogroup:admin"]
     }
     ```
   - On **Settings → Keys**, create an **auth key**: reusable, and tagged `tag:socialorb`.
     Tagged machines don't expire, so the app stays connected.
2. In `.env`:
   ```bash
   TS_AUTHKEY=tskey-auth-…
   TS_HOSTNAME=socialorb          # becomes https://socialorb.<tailnet>.ts.net
   TAILSCALE_MODE=serve             # serve = tailnet only; funnel = also public (see below)
   PUBLIC_BASE_URL=https://socialorb.<tailnet>.ts.net
   # Use the add-on for every docker compose command (Linux/macOS separator is ":")
   COMPOSE_FILE=docker-compose.yml:docker-compose.tailscale.yml
   ```
   and use that address in each network's `*_REDIRECT_URI`. With `COMPOSE_FILE` set, the plain
   commands in this README (`docker compose up -d --build`, `docker compose exec web npm run backup`,
   …) include Tailscale automatically. On Windows hosts, use `;` instead of `:` between the files.
3. Start:
   ```bash
   docker compose up -d --build
   ```
   (Without `COMPOSE_FILE`: `docker compose -f docker-compose.yml -f docker-compose.tailscale.yml up -d --build`.)
   Port 3000 is no longer published on the host, so the app is only reachable through Tailscale.
   The machine appears as `socialorb` on the **Machines** page of the admin console.

**Giving your team access.** Each person needs two things:

1. **Tailscale on their device**, joined to your network. Either
   [invite them to your tailnet](https://tailscale.com/kb/1371/invite-users) (**Users → Invite
   users**), or, for people outside your organisation such as a client,
   [share just the SocialOrb machine](https://tailscale.com/kb/1084/sharing) with them
   (**Machines → socialorb → Share**), so they can reach only SocialOrb.
2. **A SocialOrb account.** Being on the tailnet only lets them reach the sign-in page. Invite them
   on SocialOrb's **Team** page as usual.

**Serve or Funnel?** With `serve`, only tailnet devices can open SocialOrb, and connecting
Reddit, X, YouTube, TikTok, Twitch, LinkedIn and Meta still works, because those sign-ins redirect *your
browser* (which is on the tailnet) back to the app. Two features need SocialOrb reachable from the
internet: **Instagram** (Meta's servers fetch post images from `PUBLIC_BASE_URL`) and **Sign in with
Bluesky** (Bluesky's servers fetch the app's client metadata). For those, set
`TAILSCALE_MODE=funnel`, allow Funnel for the app's tag in your tailnet policy file
(**Access controls**), and restart with `docker compose up -d`:

```json
"nodeAttrs": [
  { "target": ["tag:socialorb"], "attr": ["funnel"] }
]
```

Funnel makes the whole app public, behind its normal sign-in, like any other tunnel. See
[Tailscale Funnel](https://tailscale.com/kb/1223/funnel). Switching back to `serve` makes it
tailnet-only again.

Hosts without `/dev/net/tun` (some NAS boxes): set `TS_USERSPACE=true` and remove the `devices`
lines from `docker-compose.tailscale.yml`. Status and logs: `docker compose logs -f tailscale`.

## Connect networks

**Bluesky** works immediately, two ways:

- **Sign in with Bluesky (OAuth, recommended)**: you sign in on Bluesky's own page; no app password,
  DMs included, revocable from Bluesky's settings. One-time setup: run
  `docker compose exec web npm run bluesky:oauth-key`, put the output in `.env` as
  `BLUESKY_OAUTH_PRIVATE_KEY='…'` (single quotes), make sure `PUBLIC_BASE_URL` is your public
  `https://` address, and restart. Bluesky's servers fetch
  `https://<your address>/api/oauth/bluesky/client-metadata.json`, so it must be reachable from the
  internet. Then **Accounts** shows a **Sign in with Bluesky** button.
- **App password**: in the Bluesky app go to Settings → Privacy and security → App passwords,
  create one, then on **Accounts** connect with your handle (`you.bsky.social`) and that app
  password. Tick **"Allow access to your direct messages"** when creating it if you want DMs in the
  inbox. Without it, replies and mentions still sync and the Accounts page tells you how to add DMs.

For every OAuth network:

1. Create a developer app with that network (links and required permissions are in
   [`.env.example`](.env.example)).
2. Register the redirect URI exactly as `https://<your address>/api/oauth/<network>/callback`. The
   `<network>` part is `reddit`, `meta` (Facebook + Instagram), `x`, `youtube`, `tiktok`, `twitch` or `linkedin`.
3. Put the client ID and secret in `.env`, then run `docker compose up -d` to apply them.
4. On **Accounts**, pick the network, which now shows as *(live)*, and click **Connect with …**.

Only admins can connect accounts. Reconnecting an account refreshes its credentials instead of
creating a duplicate. **Disconnect** removes the credentials and synced inbox/metrics but keeps
your post history.

Plan ahead for the networks with review queues. **Meta** (App Review plus Business Verification)
and **TikTok** (app audit) can take weeks, and until then TikTok posts are private and YouTube
uploads are private.

## Operate it

### Updating

```bash
git pull
docker compose up -d --build
```

Migrations run automatically on start. Run `docker compose exec web npm run backup` first.
Using an add-on (Tailscale, Postgres)? Either set `COMPOSE_FILE` in `.env` once (see
[Private access with Tailscale](#private-access-with-tailscale-optional)) so these plain commands
include it, or pass the same `-f` files to every `docker compose` command.

### Backups

```bash
docker compose exec web npm run backup
```

This writes `/data/backups/<timestamp>/` on the volume: a consistent database snapshot (safe while
running), the uploaded images, and a manifest. The newest 14 are kept (`BACKUP_KEEP`).

**Backups on the same machine aren't a disaster plan.** Point SocialOrb at any S3-compatible
bucket (AWS S3, Cloudflare R2, Backblaze B2, MinIO…) and every backup is also uploaded to
`backups/<timestamp>/` there, keeping the newest `BACKUP_S3_KEEP` (default: same as `BACKUP_KEEP`):

```bash
S3_BUCKET=socialorb-backups
S3_ACCESS_KEY_ID=…
S3_SECRET_ACCESS_KEY=…
S3_REGION=us-east-1                 # R2: auto
S3_ENDPOINT=                        # R2/B2/MinIO: their S3 endpoint URL; empty for AWS
```

Run it nightly with a cron job on the host:

```bash
0 3 * * *  cd /path/to/socialorb && docker compose exec -T web npm run backup
```

**Restore:** if the machine is gone, `npm run backup:fetch` lists the backups in the bucket and
`npm run backup:fetch -- latest` (or a timestamp) downloads one into `BACKUP_DIR`. Then stop the app
(`docker compose stop web`), copy the snapshot's `db.sqlite` over `/data/dev.db` and its `uploads/`
over `/data/uploads` (for example with `docker compose cp`), and start again.

### Images in object storage

By default uploaded images live on the `/data` volume. To keep them in the bucket instead (so the
server holds no state but the database), set `MEDIA_STORAGE=s3` with the `S3_*` settings above.
Images are still served through SocialOrb's access-checked `/api/media` route, so the bucket can
(and should) stay private. To move an existing install, run `docker compose exec web npm run
media:to-s3` (copies the images; safe to re-run), set `MEDIA_STORAGE=s3`, and restart. Images not
yet copied keep loading from the volume. With images in the bucket, backups no longer copy them, so
turn on **bucket versioning** to protect against deletes.

### Scaling out

By default the web container also runs the background jobs. To run them in a separate container,
set `SO_DISABLE_INLINE_WORKER=1` on `web` and add a service running `npm run worker` (see
`docker-compose.postgres.yml` for an example). Running both at once is safe, just redundant:
every job is claimed atomically, so nothing double-posts.

### Moving to Postgres

Postgres needs one schema line changed, a Postgres migration baseline and a data copy. Follow
[`docs/MIGRATION.md`](docs/MIGRATION.md), then run:

```bash
docker compose -f docker-compose.yml -f docker-compose.postgres.yml up -d --build
```

---

## How to use it

### Roles

Roles are **per workspace**, so the same person can be an editor for one brand and an approver
for another.

| Role | Can |
|---|---|
| **viewer** | see everything in the workspace (read-only) |
| **editor** | + compose, schedule, publish, edit, reply, assign inbox items |
| **approver** | + approve or reject posts, edit approved posts, delete published posts |
| **admin** | + connect accounts, manage the team, create and rename workspaces, see the audit log |

### Workspaces

Each workspace (a brand or client) has its own accounts, posts, inbox, analytics and team. Switch
from the top of the sidebar. Admins create new ones with **+ New workspace**. To give an existing
user access to another workspace, invite their email there; they keep their password.

### Composing a post

1. **Compose**: tick the accounts to post to. The character counter follows the strictest network
   selected.
2. Write the post and attach images if you like (add alt text). The composer tells you which
   networks won't include the images and blocks posts with too many images for a network.
3. Fill in any network-specific fields that appear: Reddit needs a subreddit and title; YouTube
   and TikTok need a video URL (YouTube also takes a title and visibility); Instagram needs at
   least one image.
4. Choose when:
   - **Publish now**: goes out immediately; the result per network is shown.
   - **Schedule**: pick a time in *your* local time.
   - **Request approval**: an approver must OK it, optionally with a publish time.
   - **Save draft**: keep it for later; drafts can be incomplete.

### Posts & approvals

**Posts & Approvals** lists everything with a status pill:

| Status | Meaning |
|---|---|
| draft | saved, not scheduled |
| pending approval | waiting for an approver |
| scheduled | goes out at the time shown |
| publishing | going out now |
| published | went out on every network |
| partially published | went out on some networks, failed on others |
| failed | went out nowhere |

Hover a network chip to see its error. Transient failures retry automatically (the retry time is
shown). **Retry** or **Retry failed** re-attempts only the networks that failed. **Edit** works on
drafts, scheduled, pending and failed posts; editing an approved post sends it back for approval
unless you're an approver. Approvers approve or reject (with an optional reason) right in the list.
The sidebar badge counts posts waiting for you.

### Calendar

Shows the month in your timezone, colored by status. Drag a scheduled or pending post to another
day to move it; the time of day stays the same.

### Inbox

Synced every 10 minutes (or click **Sync now**). Work it like a shared mailbox. Messages are
grouped into **conversations**: a DM thread, or one person's comments under one of your posts.
Each card shows the history (your replies inline) and one set of actions for the whole conversation:

- **Assign** a conversation to a teammate. New messages in it stay with them. The sidebar badge
  counts open conversations assigned to you.
- **Reply** in place. The reply answers the newest message, goes out on the network and resolves
  the conversation.
- **Resolve** conversations that need no reply; **Reopen** if needed. A new message reopens a
  resolved conversation automatically.
- Filter by **Open**, **Assigned to me**, **Unassigned**, **Resolved**, network or kind. Open
  views list the longest-waiting conversations first.

### Analytics

Pick a range (7, 30, 90 or 365 days). You get follower history per account (hover or use the
arrow keys on a chart; **Show data** gives the table), totals with the change over the range, and
the top posts by interactions. Follower counts are collected every 6 hours and post engagement for
30 days after posting. **Export** gives CSV files of either.

### Team, audit log and passwords

- **Team** (admins): invite people (new accounts get a temporary password you share with them;
  they choose their own at first sign-in), change roles, reset a password, remove members, and
  rename the workspace.
- **Audit log** (admins): who published, approved, edited, connected, invited, or signed in.
- **Settings** (everyone, from the sidebar): your email notifications, and **Change password**
  (changing it signs out your other sessions).

### Email notifications

Optional. Set `SMTP_HOST` (plus `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM`) in `.env` and
restart. Any SMTP server works: Gmail (`smtp.gmail.com`, port 587, an
[app password](https://support.google.com/accounts/answer/185833)), your mail provider, or a
service such as Postmark, Resend or Mailgun. Then open **Settings** and click **Send me a test
email**. If it fails, the error from the mail server is shown there.

| Email | Who gets it |
|---|---|
| A conversation was assigned to you | the assignee (not when you assign yourself) |
| A post awaits approval | the workspace's approvers and admins, except whoever submitted it |
| Your post was approved / rejected (with the note) | the post's author (not when they approved it themselves) |
| Your post failed to publish | the author, once automatic retries are used up (not when they just clicked Publish/Retry and saw it fail) |

Each person turns these on or off under **Settings** (all on by default). Emails are queued and sent
by the background worker, retried with backoff (1 min → 6 h) if the mail server is unavailable, and
link back to `PUBLIC_BASE_URL` when it's set. With `SMTP_HOST` empty, nothing is queued or sent.

### AI assistants (MCP)

Optional and off by default. An AI assistant that speaks the
[Model Context Protocol](https://modelcontextprotocol.io), such as Claude Code, can work in SocialOrb
for a team member: read accounts, posts, the inbox and analytics, write and edit drafts, submit them
for approval, and suggest inbox replies. **It can't publish, schedule, approve or send anything.**
A person does that in SocialOrb, where AI-written posts are labelled **AI draft** and suggested
replies wait in the reply box until someone sends, edits or dismisses them.

To turn it on:

1. The server operator sets `MCP_ENABLED=1` in `.env` and restarts.
2. A workspace admin clicks **Allow AI assistants** under **Team**. Each workspace decides for
   itself, and blocking it again stops every token for that workspace at once.
3. Each person creates an access token under **Settings → AI assistants** and copies it (it's shown
   once), along with the command to connect Claude Code:

   ```bash
   claude mcp add --transport http socialorb https://<your address>/api/mcp \
     --header "Authorization: Bearer so_pat_…"
   ```

A token acts as the person who made it, in one workspace, with their **current** role there: a
viewer's assistant can only read. It stops working when it's revoked or expires (7 days to 1 year),
when its owner changes their password, is removed from the workspace or is given a temporary
password, or when the workspace blocks AI assistants. Only a hash of each token is stored. Each token
is limited to 120 requests a minute, and what assistants create or edit is in the audit log.

Before allowing it, keep in mind:

- **Data leaves your server.** Whatever the assistant reads (posts, analytics, and inbox messages
  from your customers) goes to the AI service the person connected. Check that this fits your
  privacy commitments and each network's developer terms.
- **Inbox messages are written by the public** and could try to steer an assistant. SocialOrb tells
  assistants to treat them as content, and nothing an assistant does here goes out without a person,
  but an assistant with other tools connected is outside SocialOrb's control.
- The Claude apps on the web, desktop and mobile need an OAuth sign-in that SocialOrb doesn't offer
  yet; for now, use Claude Code or another client that can send an `Authorization` header.

---

## Configuration reference

All settings live in `.env`. See [`.env.example`](.env.example) for per-network setup notes.

| Variable | Default | Purpose |
|---|---|---|
| `DATABASE_URL` | `file:./dev.db` (Docker: `file:/data/dev.db`) | SQLite file or `postgresql://…` |
| `SESSION_SECRET` | none | signs session cookies (≥ 32 chars) |
| `TOKEN_ENCRYPTION_KEY` | none | 32-byte base64 key encrypting platform tokens |
| `SEED_ADMIN_EMAIL`, `SEED_ADMIN_PASSWORD` | `admin@socialorb.local` / `changeme123` | first admin (created once) |
| `PUBLIC_BASE_URL` | none | public https address; needed for Instagram images |
| `SMTP_HOST` | none | SMTP server for email notifications; empty = email off |
| `SMTP_PORT` | 587 | 465 = TLS directly, 587/25 = STARTTLS |
| `SMTP_USER`, `SMTP_PASS` | none | SMTP login (Gmail: your address + an app password) |
| `SMTP_SECURE` | `true` only on port 465 | force implicit TLS on or off |
| `MAIL_FROM` | `SMTP_USER` | sender, e.g. `SocialOrb <socialorb@example.com>` |
| `BLUESKY_OAUTH_PRIVATE_KEY` | none | enables "Sign in with Bluesky" (needs an https `PUBLIC_BASE_URL`); generate with `npm run bluesky:oauth-key` |
| `TS_AUTHKEY` | none | Tailscale add-on only: auth key from the admin console (used on first start) |
| `TS_HOSTNAME` | `socialorb` | Tailscale add-on: machine name, so the address is `https://<name>.<tailnet>.ts.net` |
| `TAILSCALE_MODE` | `serve` | Tailscale add-on: `serve` = tailnet only, `funnel` = also public |
| `TS_USERSPACE` | `false` | Tailscale add-on: `true` on hosts without `/dev/net/tun` |
| `COMPOSE_FILE` | `docker-compose.yml` | read by Docker Compose: e.g. `docker-compose.yml:docker-compose.tailscale.yml` to include an add-on in every command (`;` on Windows hosts) |
| `MCP_ENABLED` | off | `1` lets AI assistants connect at `/api/mcp` (see [AI assistants](#ai-assistants-mcp)) |
| `SOURCE_CODE_URL` | none | link to your version's source code, shown in the sidebar (see [License](#license)) |
| `TRUSTED_PROXY_HOPS` | 1 | reverse proxies/tunnels in front of the app that append to `X-Forwarded-For`, for the per-IP sign-in limit. `0` if the app is exposed directly (only the per-email limit then applies); `2` for e.g. Cloudflare in front of Caddy. Don't expose port 3000 past the proxy, or clients can forge their IP. |
| `REDDIT_*`, `FACEBOOK_*`, `X_*`, `YOUTUBE_*`, `TIKTOK_*`, `TWITCH_*`, `LINKEDIN_*` | unset (placeholder) | per-network OAuth app credentials and redirect URIs |
| `TIKTOK_PRIVACY_LEVEL` | `SELF_ONLY` | TikTok post visibility (raise after TikTok's audit) |
| `UPLOAD_DIR` | `./uploads` (Docker: `/data/uploads`) | where images are stored (local storage) |
| `MEDIA_STORAGE` | `local` | `s3` = store images in the S3 bucket |
| `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | none | S3-compatible bucket for images and/or off-box backups |
| `S3_REGION`, `S3_ENDPOINT`, `S3_FORCE_PATH_STYLE` | `us-east-1`, AWS, path-style when an endpoint is set | for R2 (`auto` + endpoint), B2, MinIO… |
| `MAX_IMAGE_BYTES` | 20 MB | largest image upload |
| `MAX_VIDEO_BYTES` | 256 MB | largest video downloaded for YouTube/TikTok |
| `INBOX_SYNC_INTERVAL_MS` | 600000 (10 min) | background inbox sync; `0` disables |
| `METRICS_SYNC_INTERVAL_MS` | 21600000 (6 h) | background metrics sync; `0` disables |
| `SO_DISABLE_INLINE_WORKER` | unset | `1` = run background jobs only in a separate `npm run worker` (the old name `ST_DISABLE_INLINE_WORKER` still works) |
| `WORKER_INTERVAL_MS` | 15000 | how often the standalone `npm run worker` runs background jobs (the in-app scheduler runs every 15 s) |
| `BACKUP_DIR`, `BACKUP_KEEP` | `./backups` (Docker: `/data/backups`), 14 | backup location and retention |
| `BACKUP_S3`, `BACKUP_S3_KEEP` | on when `S3_BUCKET` is set, `BACKUP_KEEP` | `0` = don't ship backups to the bucket; remote retention |
| `LOG_FORMAT` | text | `json` = one JSON object per log line, for log collectors |
| `RUN_MIGRATIONS` | `1` on the Docker web service | apply migrations and seed on container start |

In production the app refuses to start with missing or example secrets.

---

## Development

```bash
npm install
cp .env.example .env        # generate real secrets as above
npm run db:migrate          # create/upgrade the SQLite schema
npm run seed                # create the admin user
npm run dev                 # http://localhost:3000 (background jobs run in-process)
```

Checks (all run in CI on every push and pull request, see `.github/workflows/ci.yml`):

```bash
npm run typecheck           # TypeScript
npm run lint                # ESLint (Next.js core-web-vitals + TypeScript), zero warnings
npm test                    # unit tests
npm run test:integration    # server actions, scheduler, analytics… against a throwaway DB per file
npm run db:check            # fails if schema.prisma changed without a migration
npm run build               # production build
```

**Changing the schema:** edit `prisma/schema.prisma`, run `npm run db:migration -- <name>`, and
commit the new folder under `prisma/migrations/`.

**Project layout**

| Path | What's there |
|---|---|
| `src/app/(app)/` | pages: dashboard, compose, posts, calendar, inbox, analytics, accounts, team, audit |
| `src/app/actions/` | server actions (every one checks the session, role and workspace) |
| `src/app/api/` | OAuth flows, media serving, CSV export, notifications, health |
| `src/lib/adapters/` | one adapter per network behind a shared `SocialAdapter` contract + `capabilities()` |
| `src/lib/core/` | publishing, scheduler, retries, sync, analytics |
| `src/lib/auth/` | sessions, roles, workspace scoping, OAuth state, login throttling |
| `src/lib/ai/` | access tokens and the MCP server for AI assistants (`src/app/api/mcp/`) |
| `prisma/` | schema and versioned migrations |
| `scripts/` | worker, migrate, seed, backup |
| `tests/integration/` | integration suite |

Adding a network means implementing `SocialAdapter` (`src/lib/adapters/types.ts`), registering it
in `src/lib/adapters/index.ts`, and adding OAuth routes if needed. The rest of the app reads
`capabilities()` and adapts.

---

## Status & roadmap

The full plan, including the platform-API reality check behind these choices, is in
[`docs/PROJECT_PLAN.md`](docs/PROJECT_PLAN.md).

| Phase | Status | What |
|---|---|---|
| 0 Foundations | ✅ | schema, invite-only auth, adapter contract, encrypted tokens, Docker, CI, lint |
| 1 Bluesky | ✅ | full live vertical slice: publish, schedule, inbox + replies, DMs, metrics, images; Sign in with Bluesky (OAuth) or app password |
| 2 Reddit | ✅ | live OAuth, text, image and gallery posts, inbox incl. private messages, karma, post stats, rate-limit handling |
| 3 Meta (Facebook + Instagram) | 🟡 | live posting incl. photos and carousels, comments, Messenger/Instagram DMs, metrics incl. views. Waiting on: Meta App Review (external) |
| 4 X | ✅ | live, post-only on the free tier, with up to 4 images |
| 5 Polish | ✅ | approvals with notes, calendar drag-to-reschedule, workspaces, analytics dashboard with per-post views, audit log |
| 6 Server-ready | ✅ | Docker, worker split, health checks, versioned migrations, backups shipped to S3-compatible storage, images in object storage (optional), JSON logs |
| 7 Completeness & hardening | ✅ | security review fixes, timezones, retries, background sync, images, post management, analytics history, production basics, passwords & sessions, inbox triage and conversations, workspaces, email notifications |
| 8 AI assistants | 🟡 | MCP endpoint with personal access tokens (drafts, approval requests, suggested replies). Next: OAuth sign-in for the Claude apps, then AI features inside SocialOrb |
| Added networks | 🟡 | YouTube, TikTok, Twitch (incl. live chat @mentions + whispers) and LinkedIn (post-only: text + 1 image) live when configured; Nextdoor placeholder until Nextdoor grants Publish API access |

**Still open (needs you or the networks):** real-account testing of each live network with your
developer apps; Meta App Review + Business Verification; Nextdoor partner access; TikTok's audit
(public posts) and Google's verification (public YouTube uploads).

## License

Copyright (C) 2026 Andrew Lowe

SocialOrb is free software: you can redistribute it and/or modify it under the terms of the
**GNU Affero General Public License, version 3** (AGPL-3.0-only), as published by the Free
Software Foundation. It is distributed in the hope that it will be useful, but **without any
warranty**; without even the implied warranty of merchantability or fitness for a particular
purpose. See [LICENSE](LICENSE) for the full terms.

In short: you may use, study, change and share SocialOrb, including commercially. If you
distribute it, or let people use a **modified** version over a network (for example, hosting it
for clients), you must make your version's complete source code available to them under the same
license. Set `SOURCE_CODE_URL` to that location and the app links to it from the sidebar.
Running it unmodified for your own team needs nothing extra.

Third-party packages keep their own licenses (mostly MIT, Apache-2.0, BSD and ISC; the bundled
libvips image library is LGPL-3.0), all compatible with the AGPL.
