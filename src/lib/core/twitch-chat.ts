// Twitch chat → inbox, in real time. Twitch has no chat-history API, so for each
// connected Twitch account we hold an EventSub WebSocket and subscribe to
// channel.chat.message and user.whisper.message. Chat messages that @mention the
// channel (or reply to one of its messages) and whispers are saved to the inbox as
// they arrive; everything else in chat is ignored.
//
// Runs wherever the background jobs run (in-app scheduler or `npm run worker`).
// Several processes holding connections is harmless: items are de-duplicated by id.
//
// Protocol (https://dev.twitch.tv/docs/eventsub/handling-websocket-events/):
// session_welcome → subscribe within 10 s with the session id; session_keepalive /
// notification keep it alive; session_reconnect → open the given URL, swap once it
// welcomes (subscriptions carry over), then close the old socket; revocation →
// access was withdrawn.

import { prisma } from "@/lib/db/client";
import type { InboxMessage } from "@/lib/shared/types";
import { helixPost, isTwitchConfigured, twitchAccessToken } from "@/lib/adapters/twitch";
import { setTwitchChatStatus } from "@/lib/adapters/twitch-chat-status";
import { logger } from "@/lib/log";
import { adapterAccount, saveInboxItems } from "./sync";

const log = logger("twitch-chat");
export const EVENTSUB_WS_URL = "wss://eventsub.wss.twitch.tv/ws";
const RECONCILE_MS = 60_000;
const MAX_BACKOFF_MS = 60_000;

interface Conn {
  accountId: string;
  ws: WebSocket | null;
  pending: WebSocket | null; // replacement socket during a session_reconnect
  watchdog: ReturnType<typeof setTimeout> | null;
  retry: ReturnType<typeof setTimeout> | null;
  attempts: number;
  stopped: boolean;
}

const conns = new Map<string, Conn>();
let reconcileTimer: ReturnType<typeof setInterval> | null = null;

type Frame = {
  metadata?: { message_type?: string; subscription_type?: string };
  payload?: {
    session?: { id?: string; keepalive_timeout_seconds?: number; reconnect_url?: string };
    subscription?: { type?: string; status?: string };
    event?: Record<string, unknown>;
  };
};

// ---- turning events into inbox messages (pure, unit-testable) ----

export function chatEventToInbox(event: Record<string, unknown>, broadcasterId: string): InboxMessage | null {
  const chatter = String(event.chatter_user_id ?? "");
  if (!chatter || chatter === broadcasterId) return null; // our own messages
  const message = (event.message ?? {}) as { text?: string; fragments?: { type?: string; mention?: { user_id?: string } }[] };
  const mentionsUs = (message.fragments ?? []).some((f) => f.type === "mention" && f.mention?.user_id === broadcasterId);
  const repliesToUs = (event.reply as { parent_user_id?: string } | null | undefined)?.parent_user_id === broadcasterId;
  if (!mentionsUs && !repliesToUs) return null;
  const login = String(event.broadcaster_user_login ?? "");
  return {
    externalId: `chat:${String(event.message_id)}`,
    threadKey: `chat:${chatter}`, // one viewer's mentions form a conversation
    kind: "mention",
    author: String(event.chatter_user_login ?? event.chatter_user_name ?? chatter),
    body: String(message.text ?? ""),
    permalink: login ? `https://www.twitch.tv/${login}` : undefined,
    createdAt: new Date(),
  };
}

export function whisperEventToInbox(event: Record<string, unknown>): InboxMessage | null {
  const from = String(event.from_user_id ?? "");
  const id = String(event.whisper_id ?? "");
  if (!from || !id) return null;
  return {
    externalId: `whisper:${from}:${id}`,
    threadKey: `whisper:${from}`,
    kind: "dm",
    author: String(event.from_user_login ?? event.from_user_name ?? from),
    body: String((event.whisper as { text?: string } | undefined)?.text ?? ""),
    createdAt: new Date(),
  };
}

// ---- connection lifecycle ----

export function startTwitchChat(): void {
  if (reconcileTimer || !isTwitchConfigured()) return;
  void reconcileTwitchChat();
  reconcileTimer = setInterval(() => void reconcileTwitchChat(), RECONCILE_MS);
  reconcileTimer.unref?.();
}

export function stopTwitchChat(): void {
  if (reconcileTimer) clearInterval(reconcileTimer);
  reconcileTimer = null;
  for (const c of conns.values()) close(c);
  conns.clear();
}

// Open connections for connected Twitch accounts; close ones that went away.
export async function reconcileTwitchChat(): Promise<void> {
  try {
    const accounts = await prisma.socialAccount.findMany({ where: { network: "twitch", status: "connected" }, select: { id: true } });
    const ids = new Set(accounts.map((a) => a.id));
    for (const id of ids) if (!conns.has(id)) open(newConn(id), EVENTSUB_WS_URL);
    for (const [id, c] of conns) {
      if (!ids.has(id)) {
        close(c);
        conns.delete(id);
        setTwitchChatStatus(id, null);
      }
    }
  } catch (err) {
    log.error("reconcile failed", { err });
  }
}

function newConn(accountId: string): Conn {
  const c: Conn = { accountId, ws: null, pending: null, watchdog: null, retry: null, attempts: 0, stopped: false };
  conns.set(accountId, c);
  return c;
}

function close(c: Conn): void {
  c.stopped = true;
  if (c.watchdog) clearTimeout(c.watchdog);
  if (c.retry) clearTimeout(c.retry);
  for (const ws of [c.ws, c.pending]) {
    if (!ws) continue;
    ws.onmessage = ws.onclose = ws.onerror = null;
    try {
      ws.close();
    } catch {
      // already closed
    }
  }
  c.ws = c.pending = null;
}

function armWatchdog(c: Conn, keepaliveS: number): void {
  if (c.watchdog) clearTimeout(c.watchdog);
  // No message (not even a keepalive) for keepalive + 10 s means the connection is dead.
  c.watchdog = setTimeout(() => {
    log.warn("connection went quiet; reconnecting", { accountId: c.accountId });
    restart(c);
  }, (keepaliveS + 10) * 1000);
  c.watchdog.unref?.();
}

function restart(c: Conn): void {
  if (c.stopped) return;
  const old = c.ws;
  c.ws = null;
  if (old) {
    old.onmessage = old.onclose = old.onerror = null;
    try {
      old.close();
    } catch {
      // ignore
    }
  }
  const delay = Math.min(MAX_BACKOFF_MS, 1000 * 2 ** c.attempts);
  c.attempts++;
  c.retry = setTimeout(() => open(c, EVENTSUB_WS_URL), delay);
  c.retry.unref?.();
}

// `replacing` = this socket is the session_reconnect target for the current one.
function open(c: Conn, url: string, replacing = false): void {
  if (c.stopped) return;
  const ws = new WebSocket(url);
  if (replacing) c.pending = ws;
  else c.ws = ws;
  let keepalive = 10;

  ws.onmessage = (ev) => {
    let frame: Frame;
    try {
      frame = JSON.parse(String(ev.data));
    } catch {
      return;
    }
    const type = frame.metadata?.message_type;
    if (type === "session_welcome") {
      keepalive = frame.payload?.session?.keepalive_timeout_seconds ?? 10;
      c.attempts = 0;
      if (replacing) {
        // Swap in the new socket; subscriptions moved with the session.
        const old = c.ws;
        c.ws = ws;
        c.pending = null;
        if (old) {
          old.onmessage = old.onclose = old.onerror = null;
          old.close();
        }
      } else {
        void subscribe(c, frame.payload?.session?.id ?? "");
      }
    } else if (type === "session_reconnect") {
      const next = frame.payload?.session?.reconnect_url;
      if (next) open(c, next, true);
    } else if (type === "notification") {
      void onEvent(c.accountId, frame.metadata?.subscription_type ?? frame.payload?.subscription?.type ?? "", frame.payload?.event ?? {});
    } else if (type === "revocation") {
      const status = frame.payload?.subscription?.status ?? "revoked";
      setTwitchChatStatus(c.accountId, `Twitch withdrew chat access (${status}). Reconnect Twitch on the Accounts page.`);
    }
    if (c.ws === ws) armWatchdog(c, keepalive);
  };
  ws.onclose = () => {
    if (c.ws === ws && !c.stopped) restart(c);
  };
  ws.onerror = () => {
    // a close event follows
  };
}

async function subscribe(c: Conn, sessionId: string): Promise<void> {
  try {
    const acct = await prisma.socialAccount.findUnique({ where: { id: c.accountId } });
    if (!acct?.externalId) return;
    const token = await twitchAccessToken(adapterAccount(acct));
    const me = acct.externalId;
    const transport = { method: "websocket", session_id: sessionId };
    const chat = await helixPost(token, "/eventsub/subscriptions", {
      type: "channel.chat.message",
      version: "1",
      condition: { broadcaster_user_id: me, user_id: me },
      transport,
    });
    const whisper = await helixPost(token, "/eventsub/subscriptions", {
      type: "user.whisper.message",
      version: "1",
      condition: { user_id: me },
      transport,
    });
    const denied = (s: number) => s === 401 || s === 403;
    if (denied(chat.status)) {
      setTwitchChatStatus(c.accountId, "Twitch chat isn't connected: reconnect Twitch on the Accounts page to grant chat access.");
    } else if (chat.status >= 300) {
      setTwitchChatStatus(c.accountId, `Twitch chat subscription failed (${chat.status}).`);
    } else if (whisper.status >= 300) {
      setTwitchChatStatus(c.accountId, "Twitch whispers aren't connected (chat is): reconnect Twitch to grant whisper access.");
    } else {
      setTwitchChatStatus(c.accountId, null);
    }
  } catch (err) {
    setTwitchChatStatus(c.accountId, `Twitch chat couldn't subscribe: ${err instanceof Error ? err.message : String(err)}`);
  }
}

async function onEvent(accountId: string, type: string, event: Record<string, unknown>): Promise<void> {
  try {
    const acct = await prisma.socialAccount.findUnique({ where: { id: accountId }, select: { id: true, network: true, externalId: true } });
    if (!acct?.externalId) return;
    const item =
      type === "channel.chat.message" ? chatEventToInbox(event, acct.externalId) : type === "user.whisper.message" ? whisperEventToInbox(event) : null;
    if (item) await saveInboxItems(acct, [item]);
  } catch (err) {
    log.error("couldn't save chat event", { accountId, type, err });
  }
}
