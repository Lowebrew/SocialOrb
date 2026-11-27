// Pure helpers for analytics: ranges, series summaries, number formatting, CSV.

export const RANGE_DAYS = [7, 30, 90, 365] as const;
export type RangeDays = (typeof RANGE_DAYS)[number];

export function parseRange(raw: string | undefined | null): RangeDays {
  const n = Number(raw);
  return (RANGE_DAYS as readonly number[]).includes(n) ? (n as RangeDays) : 30;
}

export interface SeriesPoint {
  t: string; // ISO day (YYYY-MM-DD, UTC)
  v: number;
}

// Collapse raw datapoints to one per UTC day (the day's last value), oldest first.
export function dailySeries(points: { capturedAt: Date; value: number }[]): SeriesPoint[] {
  const byDay = new Map<string, { at: number; v: number }>();
  for (const p of points) {
    const day = p.capturedAt.toISOString().slice(0, 10);
    const prev = byDay.get(day);
    if (!prev || p.capturedAt.getTime() >= prev.at) byDay.set(day, { at: p.capturedAt.getTime(), v: p.value });
  }
  return [...byDay.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([t, { v }]) => ({ t, v }));
}

// First vs last value over the series (null when there's nothing to compare).
export function seriesChange(series: SeriesPoint[]): { first: number; last: number; delta: number; pct: number | null } | null {
  if (series.length < 2) return null;
  const first = series[0].v;
  const last = series[series.length - 1].v;
  return { first, last, delta: last - first, pct: first === 0 ? null : (last - first) / first };
}

// 1,284 · 12.9K · 4.2M — the stat-tile auto-compact format.
export function compactNumber(n: number): string {
  const abs = Math.abs(n);
  if (abs < 10_000) return Math.round(n).toLocaleString("en-US");
  const fmt = (v: number, suffix: string) => `${(Math.round(v * 10) / 10).toLocaleString("en-US")}${suffix}`;
  if (abs < 1_000_000) return fmt(n / 1_000, "K");
  if (abs < 1_000_000_000) return fmt(n / 1_000_000, "M");
  return fmt(n / 1_000_000_000, "B");
}

export function signed(n: number, format: (n: number) => string = compactNumber): string {
  return n > 0 ? `+${format(n)}` : n < 0 ? `−${format(-n)}` : "0";
}

export interface Engagement {
  likes: number | null;
  replies: number | null;
  reposts: number | null;
  views: number | null;
}

// Interactions (not views — views aren't comparable across networks).
export function interactions(e: Engagement): number {
  return (e.likes ?? 0) + (e.replies ?? 0) + (e.reposts ?? 0);
}

// RFC 4180 CSV. Cells starting with = + - @ (or tab/CR) are prefixed with ' so a
// spreadsheet doesn't execute them — post text and handles are user-controlled.
export function toCsv(rows: (string | number | null | undefined)[][]): string {
  const cell = (v: string | number | null | undefined) => {
    if (v === null || v === undefined) return "";
    let s = String(v);
    if (typeof v === "string" && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return rows.map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n";
}
