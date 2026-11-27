// Per-account status of the Twitch chat connection (src/lib/core/twitch-chat.ts),
// surfaced by the adapter's fetchInbox as the account's sync note. In-process: the
// connection runs wherever the background jobs run, which is also where sync runs.

const status = new Map<string, string>();

export function setTwitchChatStatus(accountId: string, problem: string | null): void {
  if (problem) status.set(accountId, problem);
  else status.delete(accountId);
}

export function getTwitchChatStatus(accountId: string): string | null {
  return status.get(accountId) ?? null;
}
