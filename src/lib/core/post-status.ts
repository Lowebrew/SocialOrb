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

export function isPublishable(status: string): boolean {
  return (PUBLISHABLE_STATUSES as readonly string[]).includes(status);
}

// Overall status once every target has been attempted.
export function rollupPostStatus(published: number, failed: number): "published" | "partial" | "failed" {
  if (published === 0) return "failed";
  return failed > 0 ? "partial" : "published";
}
