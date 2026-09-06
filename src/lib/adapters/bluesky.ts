// Bluesky adapter — REAL implementation over the AT Protocol (@atproto/api).
// Bluesky is free and open (no app review), so this is the reference adapter that
// exercises the full pipeline. Auth uses an app password (Settings -> App Passwords
// in the Bluesky app); a production build would move to AT Protocol OAuth.

import { AtpAgent } from "@atproto/api";
import type {
  Capabilities,
  ConnectInput,
  Draft,
  InboxMessage,
  MetricPoint,
  PublishResult,
} from "@/lib/shared/types";
import type { AdapterAccount, ConnectResult, SocialAdapter } from "./types";

const SERVICE = "https://bsky.social";

function rkeyFromUri(uri: string): string {
  // at://did/app.bsky.feed.post/<rkey>
  return uri.split("/").pop() ?? "";
}

async function agentFor(creds?: Record<string, string>): Promise<AtpAgent> {
  if (!creds?.identifier || !creds?.password) {
    throw new Error("Bluesky account is missing stored credentials.");
  }
  const agent = new AtpAgent({ service: SERVICE });
  await agent.login({ identifier: creds.identifier, password: creds.password });
  return agent;
}

export const blueskyAdapter: SocialAdapter = {
  network: "bluesky",

  capabilities(): Capabilities {
    return {
      publish: true,
      schedule: true,
      inbox: { comments: true, mentions: true, dms: true },
      analytics: true,
      notes: ["Open & free — no app review. App-password auth in the prototype."],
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
    const agent = await agentFor(account.creds);
    const res = await agent.post({ text: draft.body });
    const rkey = rkeyFromUri(res.uri);
    return {
      externalPostId: res.uri,
      permalink: `https://bsky.app/profile/${account.handle}/post/${rkey}`,
    };
  },

  async fetchInbox(account: AdapterAccount): Promise<InboxMessage[]> {
    const agent = await agentFor(account.creds);
    const res = await agent.listNotifications({ limit: 30 });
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
    const agent = await agentFor(account.creds);
    const posts = await agent.getPosts({ uris: [externalId] });
    const parent = posts.data.posts[0];
    if (!parent) throw new Error("Could not find the post to reply to.");
    const ref = { uri: parent.uri, cid: parent.cid };
    await agent.post({ text: body, reply: { root: ref, parent: ref } });
  },

  async fetchMetrics(account: AdapterAccount): Promise<MetricPoint[]> {
    const agent = await agentFor(account.creds);
    const did = account.externalId ?? agent.session?.did;
    if (!did) return [];
    const profile = await agent.getProfile({ actor: did });
    return [
      { kind: "followers", value: profile.data.followersCount ?? 0 },
      { kind: "posts", value: profile.data.postsCount ?? 0 },
    ];
  },
};
