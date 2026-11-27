// Post status vocabulary shared by the publisher and the UI.
//   draft | pending_approval | scheduled | publishing | published | partial | failed
// "partial" = at least one target published and at least one failed; the
// per-network detail lives on PostTarget.

export type Tone = "ok" | "warn" | "danger" | "muted";

export const POST_STATUS_TONE: Record<string, Tone> = {
  published: "ok",
  partial: "warn",
  scheduled: "warn",
  pending_approval: "warn",
  failed: "danger",
  publishing: "muted",
  draft: "muted",
};

export function postStatusTone(status: string): Tone {
  return POST_STATUS_TONE[status] ?? "muted";
}

export function postStatusLabel(status: string): string {
  return status === "partial" ? "partially published" : status.replace(/_/g, " ");
}

// Statuses from which "Publish now" / "Retry" may start a publish. Already-published
// targets are skipped, so retrying a partial post only re-attempts the failures.
export const PUBLISHABLE_STATUSES = ["draft", "scheduled", "failed", "partial"] as const;

// Statuses whose content can still be edited — nothing has gone out yet.
export const EDITABLE_STATUSES = ["draft", "scheduled", "pending_approval", "failed"] as const;

export function isEditable(status: string): boolean {
  return (EDITABLE_STATUSES as readonly string[]).includes(status);
}

export function isPublishable(status: string): boolean {
  return (PUBLISHABLE_STATUSES as readonly string[]).includes(status);
}

// Overall status once every target has been attempted.
export function rollupPostStatus(published: number, failed: number): "published" | "partial" | "failed" {
  if (published === 0) return "failed";
  return failed > 0 ? "partial" : "published";
}

// Automatic retries for transient publish failures: up to MAX_ATTEMPTS total,
// waiting RETRY_DELAYS_MS[attempt - 1] after each failed attempt. Permanent
// failures are never retried automatically (people can still click Retry).
export const MAX_ATTEMPTS = 3;
export const RETRY_DELAYS_MS = [5 * 60_000, 30 * 60_000];

export function nextRetryAt(attempts: number, permanent: boolean, now = Date.now()): Date | null {
  if (permanent || attempts >= MAX_ATTEMPTS) return null;
  return new Date(now + RETRY_DELAYS_MS[Math.min(attempts, RETRY_DELAYS_MS.length) - 1]);
}
