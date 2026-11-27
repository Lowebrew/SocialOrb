import { prisma } from "@/lib/db/client";
import { requirePageContext } from "@/lib/auth/workspace";
import { postStatusLabel, postStatusTone } from "@/lib/core/post-status";

export default async function CalendarPage() {
  const { workspaceId } = await requirePageContext();
  const now = new Date();
  const year = now.getFullYear();
  const month = now.getMonth();
  const first = new Date(year, month, 1);
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const startWeekday = first.getDay(); // 0 = Sun

  const monthStart = new Date(year, month, 1);
  const monthEnd = new Date(year, month + 1, 1);

  const posts = await prisma.post.findMany({
    where: { workspaceId },
    orderBy: { createdAt: "asc" },
    include: { targets: { include: { account: true } } },
  });

  // Bucket posts by day-of-month using scheduledAt when present, else createdAt.
  const byDay: Record<number, typeof posts> = {};
  for (const p of posts) {
    const when = p.scheduledAt ?? p.createdAt;
    if (when >= monthStart && when < monthEnd) {
      const d = when.getDate();
      (byDay[d] ||= []).push(p);
    }
  }

  const cells: (number | null)[] = [];
  for (let i = 0; i < startWeekday; i++) cells.push(null);
  for (let d = 1; d <= daysInMonth; d++) cells.push(d);

  const monthName = first.toLocaleString(undefined, { month: "long", year: "numeric" });

  return (
    <>
      <div className="pagehead">
        <h1>Calendar</h1>
        <p>{monthName} — scheduled and published posts across all networks.</p>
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
                background: d === now.getDate() ? "var(--panel-2)" : "transparent",
              }}
            >
              {d && (
                <>
                  <div className="muted" style={{ fontSize: 11, marginBottom: 4 }}>{d}</div>
                  <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                    {(byDay[d] ?? []).slice(0, 3).map((p) => (
                      <div
                        key={p.id}
                        title={`${postStatusLabel(p.status)} — ${p.body}`}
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
