import Link from "next/link";
import { prisma } from "@/lib/db/client";
import { requirePageContext } from "@/lib/auth/workspace";
import { postStatusLabel, postStatusTone } from "@/lib/core/post-status";
import { formatTime, monthKey, zonedParts } from "@/lib/time";
import { getViewerTimeZone } from "@/lib/viewer-time-zone";

const DAY_MS = 24 * 60 * 60 * 1000;

export default async function CalendarPage({ searchParams }: { searchParams: Promise<{ month?: string }> }) {
  const { workspaceId } = await requirePageContext();
  const tz = await getViewerTimeZone();
  const today = zonedParts(new Date(), tz);

  // ?month=YYYY-MM, defaulting to the viewer's current month.
  const match = /^(\d{4})-(\d{2})$/.exec((await searchParams).month ?? "");
  let year = match ? Number(match[1]) : today.year;
  let month = match ? Number(match[2]) : today.month;
  if (month < 1 || month > 12) ({ year, month } = today);

  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const startWeekday = new Date(Date.UTC(year, month - 1, 1)).getUTCDay(); // 0 = Sun

  // Fetch a UTC window padded by a day on each side (covers every timezone), then
  // bucket each post by its calendar day in the VIEWER's zone.
  const from = new Date(Date.UTC(year, month - 1, 1) - DAY_MS);
  const to = new Date(Date.UTC(year, month, 1) + DAY_MS);
  const posts = await prisma.post.findMany({
    where: {
      workspaceId,
      OR: [{ scheduledAt: { gte: from, lt: to } }, { scheduledAt: null, createdAt: { gte: from, lt: to } }],
    },
    select: { id: true, body: true, status: true, scheduledAt: true, createdAt: true },
  });

  const byDay: Record<number, (typeof posts[number] & { when: Date })[]> = {};
  for (const p of posts) {
    const when = p.scheduledAt ?? p.createdAt;
    const d = zonedParts(when, tz);
    if (d.year === year && d.month === month) (byDay[d.day] ||= []).push({ ...p, when });
  }
  for (const list of Object.values(byDay)) list.sort((a, b) => a.when.getTime() - b.when.getTime());

  const cells: (number | null)[] = [];
  for (let i = 0; i < startWeekday; i++) cells.push(null);
  for (let d = 1; d <= daysInMonth; d++) cells.push(d);

  const monthName = new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric", timeZone: "UTC" }).format(
    new Date(Date.UTC(year, month - 1, 1)),
  );
  const isCurrentMonth = year === today.year && month === today.month;

  return (
    <>
      <div className="pagehead">
        <div className="spread">
          <div>
            <h1>Calendar</h1>
            <p>{monthName} — scheduled and published posts across all networks ({tz}).</p>
          </div>
          <div className="row" style={{ gap: 6 }}>
            <Link className="btn secondary small" href={`/calendar?month=${monthKey(year, month - 1)}`}>← Prev</Link>
            {!isCurrentMonth && <Link className="btn secondary small" href="/calendar">Today</Link>}
            <Link className="btn secondary small" href={`/calendar?month=${monthKey(year, month + 1)}`}>Next →</Link>
          </div>
        </div>
      </div>

      <div className="card">
        <div style={{ display: "grid", gridTemplateColumns: "repeat(7, 1fr)", gap: 8 }}>
          {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((d) => (
            <div key={d} className="muted" style={{ fontSize: 11, textAlign: "center", textTransform: "uppercase", letterSpacing: ".04em" }}>{d}</div>
          ))}
          {cells.map((d, i) => (
            <div
              key={i}
              style={{
                minHeight: 92,
                border: "1px solid var(--border)",
                borderRadius: 8,
                padding: 6,
                background: isCurrentMonth && d === today.day ? "var(--panel-2)" : "transparent",
              }}
            >
              {d && (
                <>
                  <div className="muted" style={{ fontSize: 11, marginBottom: 4 }}>{d}</div>
                  <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                    {(byDay[d] ?? []).slice(0, 3).map((p) => (
                      <div
                        key={p.id}
                        title={`${formatTime(p.when, tz)} · ${postStatusLabel(p.status)} — ${p.body}`}
                        style={{
                          fontSize: 11,
                          padding: "2px 6px",
                          borderRadius: 6,
                          borderLeft: `3px solid var(--${postStatusTone(p.status)})`,
                          background: "var(--bg)",
                          whiteSpace: "nowrap",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                        }}
                      >
                        {p.body.slice(0, 22) || "(empty)"}
                      </div>
                    ))}
                    {(byDay[d]?.length ?? 0) > 3 && (
                      <div className="muted" style={{ fontSize: 10 }}>+{byDay[d]!.length - 3} more</div>
                    )}
                  </div>
                </>
              )}
            </div>
          ))}
        </div>
        <div className="row" style={{ marginTop: 14, gap: 16, fontSize: 12 }} >
          <span className="row"><span className="dot" style={{ background: "var(--ok)" }} /> published</span>
          <span className="row"><span className="dot" style={{ background: "var(--warn)" }} /> scheduled / pending / partial</span>
          <span className="row"><span className="dot" style={{ background: "var(--danger)" }} /> failed</span>
        </div>
      </div>
    </>
  );
}
