// Bluesky adapter — REAL implementation over the AT Protocol (@atproto/api).
// Bluesky is free and open (no app review), so this is the reference adapter that
// exercises the full pipeline. Auth uses an app password (Settings -> App Passwords
// in the Bluesky app); a production build would move to AT Protocol OAuth.
//
// Sessions are cached per account and reused: Bluesky rate-limits logins
// (createSession) far more tightly than other calls, so logging in on every
// publish/sync would get busy accounts throttled. AtpAgent refreshes its access
// token itself; if the session is gone entirely we log in again once.
//
// DMs: Bluesky chat lives on a separate service (api.bsky.chat) reached through the
// user's PDS with a proxy header. App passwords only get chat access when created
// with "Allow access to your direct messages"; without it, replies and mentions
// still sync and the Accounts page says how to fix it. DM inbox ids are
// "chat:<convoId>:<messageId>" so a reply knows which conversation to send to.

import { Agent, AtpAgent, RichText } from "@atproto/api";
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
import { InboxPartialError, PermanentPublishError } from "./types";
import { blueskyOAuthClient } from "./bluesky-oauth";
import { readMediaBytes } from "@/lib/media/store";
import { fitJpegWithin } from "@/lib/media/image";

const SERVICE = "https://bsky.social";
const BLOB_MAX_BYTES = 1_000_000; // app.bsky.embed.images per-image limit
const CHAT_SERVICE_DID = "did:web:api.bsky.chat";
const DM_LOOKBACK_MS = 7 * 24 * 3600_000; // conversations active in the last week
const DM_MAX_CONVOS = 20;
const DM_MESSAGES_PER_CONVO = 25;
export const NO_DM_ACCESS =
  "Bluesky DMs aren't available: this app password wasn't created with \"Allow access to your direct messages\". " +
  "Create a new app password with that box ticked and reconnect Bluesky. (Replies and mentions still sync.)";

function chatAgent(agent: Agent): Agent {
  return agent.withProxy("bsky_chat", CHAT_SERVICE_DID);
}

// The PDS refuses chat calls from app passwords without DM access ("Bad token method").
function isNoChatAccess(err: unknown): boolean {
  const e = err as { status?: number; error?: string; message?: string };
  return /token (method|scope)|privileged/i.test(e?.message ?? "") || (e?.status === 400 && e?.error === "InvalidToken");
}

function chatId(convoId: string, messageId: string): string {
  return `chat:${convoId}:${messageId}`;
}

export function parseChatId(externalId: string): { convoId: string; messageId: string } | null {
  const m = externalId.match(/^chat:([^:]+):(.+)$/);
  return m ? { convoId: m[1], messageId: m[2] } : null;
}

// Incoming DMs (not our own) from recently active conversations.
async function fetchDms(agent: Agent, now = Date.now()): Promise<InboxMessage[]> {
  const chat = chatAgent(agent);
  const self = agent.did;
  const since = now - DM_LOOKBACK_MS;
  const out: InboxMessage[] = [];
  const convos = await chat.chat.bsky.convo.listConvos({ limit: DM_MAX_CONVOS });
  for (const convo of convos.data.convos) {
    const last = convo.lastMessage as { sentAt?: string } | undefined;
    if (!last?.sentAt || Date.parse(last.sentAt) < since) continue;
    const handles = new Map(convo.members.map((m) => [m.did, m.handle]));
    const res = await chat.chat.bsky.convo.getMessages({ convoId: convo.id, limit: DM_MESSAGES_PER_CONVO });
    for (const msg of res.data.messages) {
      const m = msg as { id?: string; text?: string; sentAt?: string; sender?: { did?: string } };
      if (!m.id || typeof m.text !== "string" || !m.sentAt || !m.sender?.did) continue; // deleted messages
      if (m.sender.did === self || Date.parse(m.sentAt) < since) continue;
      out.push({
        externalId: chatId(convo.id, m.id),
        threadKey: `chat:${convo.id}`,
        kind: "dm",
        author: handles.get(m.sender.did) ?? m.sender.did,
        body: m.text,
        permalink: `https://bsky.app/messages/${convo.id}`,
        createdAt: new Date(m.sentAt),
      });
    }
  }
  return out;
}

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
// Accounts connected with OAuth (creds.oauth = "1"): restore the DPoP session for
// the DID; the client library refreshes tokens (serialized across processes).
async function withOAuthAgent<T>(account: AdapterAccount, fn: (agent: Agent) => Promise<T>): Promise<T> {
  const did = account.creds?.did || account.externalId;
  if (!did) throw new PermanentPublishError("Bluesky account is missing its DID — reconnect it.");
  let session;
  try {
    session = await (await blueskyOAuthClient()).restore(did);
  } catch (err) {
    throw new PermanentPublishError(
      `Bluesky sign-in expired or was revoked — reconnect Bluesky on the Accounts page. (${err instanceof Error ? err.message : err})`,
    );
  }
  return fn(new Agent(session));
}

async function withAgent<T>(account: AdapterAccount, fn: (agent: Agent) => Promise<T>): Promise<T> {
  if (account.creds?.oauth === "1") return withOAuthAgent(account, fn);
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
      inbox: { comments: true, mentions: true, dms: true },
      analytics: true,
      notes: [
        "Open & free — no app review. App-password auth in the prototype.",
        "Inbox = replies, mentions and DMs. DMs need an app password created with \"Allow access to your direct messages\".",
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
    // DM errors are caught inside the callback so a missing chat permission doesn't
    // look like a dead session to withAgent (which would log in again for nothing).
    const { res, dms, dmError } = await withAgent(account, async (agent) => {
      const res = await agent.listNotifications({ limit: 30 });
      try {
        return { res, dms: await fetchDms(agent), dmError: null as unknown };
      } catch (err) {
        return { res, dms: [] as InboxMessage[], dmError: err };
      }
    });
    const out: InboxMessage[] = [];
    for (const n of res.data.notifications) {
      let kind: InboxMessage["kind"] | null = null;
      if (n.reason === "reply") kind = "comment";
      else if (n.reason === "mention") kind = "mention";
      if (!kind) continue; // ignore likes/reposts/follows for the inbox
      const record = n.record as { text?: string; reply?: { root?: { uri?: string } } } | undefined;
      out.push({
        externalId: n.uri,
        // One person's replies under one of our threads form a conversation.
        threadKey: `post:${record?.reply?.root?.uri ?? n.uri}:${n.author.did}`,
        kind,
        author: n.author.handle,
        body: record?.text ?? "",
        permalink: `https://bsky.app/profile/${n.author.handle}/post/${rkeyFromUri(n.uri)}`,
        createdAt: new Date(n.indexedAt),
      });
    }
    out.push(...dms);
    if (dmError) {
      const msg = isNoChatAccess(dmError) ? NO_DM_ACCESS : `Bluesky DMs couldn't be read: ${(dmError as Error)?.message ?? dmError}`;
      throw new InboxPartialError(msg, out);
    }
    return out;
  },

  async reply(account: AdapterAccount, externalId: string, body: string): Promise<void> {
    const dm = parseChatId(externalId);
    if (dm) {
      await withAgent(account, async (agent) => {
        const rt = new RichText({ text: body });
        await rt.detectFacets(agent);
        try {
          await chatAgent(agent).chat.bsky.convo.sendMessage({ convoId: dm.convoId, message: { text: rt.text, facets: rt.facets } });
        } catch (err) {
          if (isNoChatAccess(err)) throw new Error(NO_DM_ACCESS);
          throw err;
        }
      });
      return;
    }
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
      const did = account.externalId ?? agent.did;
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
