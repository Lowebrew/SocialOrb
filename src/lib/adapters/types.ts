// The SocialAdapter contract — the heart of the design. Every network implements
// this identical interface so core business logic never special-cases a platform.
// Maps to a future `packages/adapters`.

import type {
  Capabilities,
  ConnectInput,
  Draft,
  InboxMessage,
  MetricPoint,
  Network,
  PostEngagement,
  PublishResult,
} from "@/lib/shared/types";

// An account as the adapter needs it: identity plus its (already-decrypted) creds.
export interface AdapterAccount {
  id: string;
  network: Network;
  handle: string;
  displayName: string;
  externalId?: string | null;
  creds?: AdapterCreds;
}

export type AdapterCreds = Record<string, string>;

export interface ConnectResult {
  externalId: string;
  displayName: string;
  handle: string;
  creds: AdapterCreds; // stored encrypted by the caller
}

export interface SocialAdapter {
  readonly network: Network;

  // Static description of what this network can do right now.
  capabilities(): Capabilities;

  // Exchange user-entered credentials for a verified account + storable creds.
  connect(input: ConnectInput): Promise<ConnectResult>;

  // Create a post.
  publish(account: AdapterAccount, draft: Draft): Promise<PublishResult>;

  // Pull new comments/mentions/DMs since a timestamp, normalized.
  fetchInbox(account: AdapterAccount, since?: Date): Promise<InboxMessage[]>;

  // Reply to an inbox item.
  reply(account: AdapterAccount, externalId: string, body: string): Promise<void>;

  // Pull normalized metrics.
  fetchMetrics(account: AdapterAccount): Promise<MetricPoint[]>;

  // Optional: engagement for posts this account published, keyed by externalPostId.
  // Networks whose API (or plan) can't read post stats simply don't implement it.
  fetchPostMetrics?(account: AdapterAccount, externalPostIds: string[]): Promise<Record<string, PostEngagement>>;
}

// A publish failure that retrying cannot fix (missing input, unsupported content,
// account needs reconnecting). Anything else — network errors, 5xx, rate limits —
// is treated as transient and retried automatically with backoff.
export class PermanentPublishError extends Error {
  readonly permanent = true;
}

// fetchInbox got SOME items but part of the inbox couldn't be read (e.g. Bluesky
// DMs when the app password lacks chat access). The items are still saved and the
// message is shown on the Accounts page, instead of failing the whole sync.
export class InboxPartialError extends Error {
  constructor(
    message: string,
    readonly items: InboxMessage[],
  ) {
    super(message);
  }
}

export function isPermanentPublishError(err: unknown): boolean {
  return (err as { permanent?: boolean } | null)?.permanent === true;
}
