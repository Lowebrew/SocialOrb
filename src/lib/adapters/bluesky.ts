// Bluesky adapter — REAL implementation over the AT Protocol (@atproto/api).
// Bluesky is free and open (no app review), so this is the reference adapter that
// exercises the full pipeline. Auth uses an app password (Settings -> App Passwords
// in the Bluesky app); a production build would move to AT Protocol OAuth.
//
// Sessions are cached per account and reused: Bluesky rate-limits logins
// (createSession) far more tightly than other calls, so logging in on every
// publish/sync would get busy accounts throttled. AtpAgent refreshes its access
// token itself; if the session is gone entirely we log in again once.

import { AtpAgent, RichText } from "@atproto/api";
import type {
  Capabilities,
  ConnectInput,
  Draft,
  InboxMessage,
  MetricPoint,
  PostEngagement,
  PublishResult,
} from "@/lib/shared/types";
import type { AdapterAccount, ConnectResult, SocialAdapter } from "./types";
import { readMediaBytes } from "@/lib/media/store";
import { fitJpegWithin } from "@/lib/media/image";

const SERVICE = "https://bsky.social";
const BLOB_MAX_BYTES = 1_000_000; // app.bsky.embed.images per-image limit

function rkeyFromUri(uri: string): string {
  // at://did/app.bsky.feed.post/<rkey>
  return uri.split("/").pop() ?? "";
}

const sessions = new Map<string, { password: string; agent: Promise<AtpAgent> }>();

function login(identifier: string, password: string): Promise<AtpAgent> {
  const agent = new AtpAgent({ service: SERVICE });
  return agent.login({ identifier, password }).then(() => agent);
}

function isAuthError(err: unknown): boolean {
  const e = err as { status?: number; error?: string };
  return e?.status === 401 || e?.error === "ExpiredToken" || e?.error === "AuthenticationRequired" || e?.error === "InvalidToken";
}

// Runs fn with a cached, logged-in agent for this account; re-logs in once if the session died.
async function withAgent<T>(account: AdapterAccount, fn: (agent: AtpAgent) => Promise<T>): Promise<T> {
  const identifier = account.creds?.identifier;
  const password = account.creds?.password;
  if (!identifier || !password) throw new Error("Bluesky account is missing stored credentials.");

  const key = `${account.id}:${identifier}`;
  let cached = sessions.get(key);
  if (!cached || cached.password !== password) {
    cached = { password, agent: login(identifier, password) };
    sessions.set(key, cached);
  }
  let agent: AtpAgent;
  try {
    agent = await cached.agent;
  } catch (err) {
    sessions.delete(key); // don't cache a failed login
    throw err;
  }
  try {
    return await fn(agent);
  } catch (err) {
    if (!isAuthError(err)) throw err;
    const fresh = { password, agent: login(identifier, password) };
    sessions.set(key, fresh);
    return fn(await fresh.agent);
  }
}

export const blueskyAdapter: SocialAdapter = {
  network: "bluesky",

  capabilities(): Capabilities {
    return {
      publish: true,
      schedule: true,
      inbox: { comments: true, mentions: true, dms: false },
      analytics: true,
      notes: [
        "Open & free — no app review. App-password auth in the prototype.",
        "Inbox = replies and mentions. Bluesky chat (DMs) isn't synced yet.",
      ],
      limits: { maxChars: 300, maxMedia: 4 },
    };
  },

  async connect(input: ConnectInput): Promise<ConnectResult> {
    const identifier = input.handle.replace(/^@/, "").trim();
    const password = (input.secret ?? "").trim();
    if (!password) throw new Error("An app password is required to connect Bluesky.");

    const agent = new AtpAgent({ service: SERVICE });
    await agent.login({ identifier, password });
    const did = agent.session?.did;
    if (!did) throw new Error("Bluesky login did not return a session.");

    const profile = await agent.getProfile({ actor: did });
    return {
      externalId: did,
      handle: profile.data.handle,
      displayName: profile.data.displayName || profile.data.handle,
      creds: { identifier, password },
    };
  },

  async publish(account: AdapterAccount, draft: Draft): Promise<PublishResult> {
    const res = await withAgent(account, async (agent) => {
      // Detect links, @mentions and #tags so they're clickable on Bluesky.
      const rt = new RichText({ text: draft.body });
      await rt.detectFacets(agent);

      // Attach up to 4 images, each recompressed to fit Bluesky's 1 MB blob limit.
      const images = [];
      for (const m of draft.media.slice(0, 4)) {
        const img = await fitJpegWithin(await readMediaBytes(m.assetId), BLOB_MAX_BYTES);
        const blob = await agent.uploadBlob(img.bytes, { encoding: "image/jpeg" });
        images.push({ image: blob.data.blob, alt: m.alt ?? "", aspectRatio: { width: img.width, height: img.height } });
      }
      return agent.post({
        text: rt.text,
        facets: rt.facets,
        ...(images.length ? { embed: { $type: "app.bsky.embed.images", images } } : {}),
      });
    });
    const rkey = rkeyFromUri(res.uri);
    return {
      externalPostId: res.uri,
      permalink: `https://bsky.app/profile/${account.handle}/post/${rkey}`,
    };
  },

  async fetchInbox(account: AdapterAccount): Promise<InboxMessage[]> {
    const res = await withAgent(account, (agent) => agent.listNotifications({ limit: 30 }));
    const out: InboxMessage[] = [];
    for (const n of res.data.notifications) {
      let kind: InboxMessage["kind"] | null = null;
      if (n.reason === "reply") kind = "comment";
      else if (n.reason === "mention") kind = "mention";
      if (!kind) continue; // ignore likes/reposts/follows for the inbox
      const record = n.record as { text?: string } | undefined;
      out.push({
        externalId: n.uri,
        kind,
        author: n.author.handle,
        body: record?.text ?? "",
        permalink: `https://bsky.app/profile/${n.author.handle}/post/${rkeyFromUri(n.uri)}`,
        createdAt: new Date(n.indexedAt),
      });
    }
    return out;
  },

  async reply(account: AdapterAccount, externalId: string, body: string): Promise<void> {
    await withAgent(account, async (agent) => {
      const posts = await agent.getPosts({ uris: [externalId] });
      const parent = posts.data.posts[0];
      if (!parent) throw new Error("Could not find the post to reply to.");
      // Keep the thread root when replying to a reply, so the reply lands in the right thread.
      const parentRef = { uri: parent.uri, cid: parent.cid };
      const record = parent.record as { reply?: { root?: { uri: string; cid: string } } };
      const root = record.reply?.root ?? parentRef;
      const rt = new RichText({ text: body });
      await rt.detectFacets(agent);
      await agent.post({ text: rt.text, facets: rt.facets, reply: { root, parent: parentRef } });
    });
  },

  async fetchMetrics(account: AdapterAccount): Promise<MetricPoint[]> {
    const profile = await withAgent(account, async (agent) => {
      const did = account.externalId ?? agent.session?.did;
      return did ? agent.getProfile({ actor: did }) : null;
    });
    if (!profile) return [];
    return [
      { kind: "followers", value: profile.data.followersCount ?? 0 },
      { kind: "posts", value: profile.data.postsCount ?? 0 },
    ];
  },

  // Likes / replies / reposts+quotes for our posts (getPosts takes up to 25 URIs).
  async fetchPostMetrics(account: AdapterAccount, ids: string[]): Promise<Record<string, PostEngagement>> {
    const out: Record<string, PostEngagement> = {};
    await withAgent(account, async (agent) => {
      for (let i = 0; i < ids.length; i += 25) {
        const res = await agent.getPosts({ uris: ids.slice(i, i + 25) });
        for (const p of res.data.posts) {
          out[p.uri] = { likes: p.likeCount ?? 0, replies: p.replyCount ?? 0, reposts: (p.repostCount ?? 0) + (p.quoteCount ?? 0) };
        }
      }
    });
    return out;
  },
};
