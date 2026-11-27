"use client";

// Month grid with drag-and-drop rescheduling. Dropping a scheduled/pending post on
// another day keeps its time of day (in the browser's local time) and moves the date.

import { useState, useTransition } from "react";
import { reschedulePostAction } from "@/app/actions/posts";

export interface CalendarPost {
  id: string;
  label: string;
  title: string;
  tone: string;
  iso: string; // the instant it's placed at (scheduledAt, else createdAt)
  movable: boolean;
}

export type CalendarCell = null | { day: number; isToday: boolean; posts: CalendarPost[] };

export function CalendarGrid({
  cells,
  year,
  month,
  canMove,
}: {
  cells: CalendarCell[];
  year: number;
  month: number; // 1-12
  canMove: boolean;
}) {
  const [dragId, setDragId] = useState<string | null>(null);
  const [overDay, setOverDay] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function drop(day: number) {
    const post = cells.flatMap((c) => c?.posts ?? []).find((p) => p.id === dragId);
    setDragId(null);
    setOverDay(null);
    if (!post) return;
    const from = new Date(post.iso);
    const to = new Date(year, month - 1, day, from.getHours(), from.getMinutes());
    if (to.toDateString() === from.toDateString()) return;
    setError(null);
    startTransition(async () => {
      const res = await reschedulePostAction(post.id, to.toISOString());
      if (res.error) setError(res.error);
    });
  }

  return (
    <>
      {error && <div className="errbox">{error}</div>}
      {canMove && (
        <p className="muted" style={{ fontSize: 12, marginTop: 0 }}>
          Drag a scheduled or pending post to another day to reschedule it (keeps its time).{pending ? " Saving…" : ""}
        </p>
      )}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(7, 1fr)", gap: 8, opacity: pending ? 0.7 : 1 }}>
        {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((d) => (
          <div key={d} className="muted" style={{ fontSize: 11, textAlign: "center", textTransform: "uppercase", letterSpacing: ".04em" }}>{d}</div>
        ))}
        {cells.map((c, i) => (
          <div
            key={i}
            onDragOver={c && dragId ? (e) => { e.preventDefault(); setOverDay(c.day); } : undefined}
            onDragLeave={c ? () => setOverDay((d) => (d === c.day ? null : d)) : undefined}
            onDrop={c ? (e) => { e.preventDefault(); drop(c.day); } : undefined}
            style={{
              minHeight: 92,
              border: `1px ${c && overDay === c.day ? "dashed var(--warn)" : "solid var(--border)"}`,
              borderRadius: 8,
              padding: 6,
              background: c?.isToday ? "var(--panel-2)" : "transparent",
            }}
          >
            {c && (
              <>
                <div className="muted" style={{ fontSize: 11, marginBottom: 4 }}>{c.day}</div>
                <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                  {c.posts.slice(0, 3).map((p) => {
                    const draggable = canMove && p.movable;
                    return (
                      <div
                        key={p.id}
                        title={p.title}
                        draggable={draggable}
                        onDragStart={draggable ? (e) => { e.dataTransfer.effectAllowed = "move"; setDragId(p.id); } : undefined}
                        onDragEnd={() => { setDragId(null); setOverDay(null); }}
                        style={{
                          fontSize: 11,
                          padding: "2px 6px",
                          borderRadius: 6,
                          borderLeft: `3px solid var(--${p.tone})`,
                          background: "var(--bg)",
                          whiteSpace: "nowrap",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          cursor: draggable ? "grab" : "default",
                          opacity: dragId === p.id ? 0.4 : 1,
                        }}
                      >
                        {p.label}
                      </div>
                    );
                  })}
                  {c.posts.length > 3 && <div className="muted" style={{ fontSize: 10 }}>+{c.posts.length - 3} more</div>}
                </div>
              </>
            )}
          </div>
        ))}
      </div>
    </>
  );
}
