// Timezone-aware date helpers. The server runs in its own zone (UTC in Docker), so
// anything shown to a person is formatted in THEIR zone, which the browser reports
// via the st_tz cookie (see TimeZoneSync). Pure functions — safe anywhere.

export const TZ_COOKIE = "st_tz";

export function safeTimeZone(tz: string | undefined | null): string {
  if (!tz) return "UTC";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return tz;
  } catch {
    return "UTC";
  }
}

export function formatDateTime(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: safeTimeZone(timeZone),
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}

export function formatTime(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-US", { timeZone: safeTimeZone(timeZone), timeStyle: "short" }).format(date);
}

// Calendar date of an instant in a given zone. month is 1-12.
export function zonedParts(date: Date, timeZone: string): { year: number; month: number; day: number } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: safeTimeZone(timeZone),
    year: "numeric",
    month: "numeric",
    day: "numeric",
  }).formatToParts(date);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return { year: get("year"), month: get("month"), day: get("day") };
}

// "YYYY-MM" for a (possibly out-of-range) month, normalising year roll-over.
export function monthKey(year: number, month: number): string {
  const d = new Date(Date.UTC(year, month - 1, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

// Parses a scheduled time sent by the composer. Requires an explicit offset/Z so
// the instant is unambiguous (a bare "2026-11-27T09:00" would be read in the
// SERVER's zone). Returns null if invalid.
export function parseScheduledAt(raw: string): Date | null {
  if (!/(Z|[+-]\d{2}:?\d{2})$/.test(raw)) return null;
  const d = new Date(raw);
  return isNaN(d.getTime()) ? null : d;
}
