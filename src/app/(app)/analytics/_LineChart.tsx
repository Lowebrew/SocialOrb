"use client";

// Single-series line chart (one account's followers over time).
// Specs: 2px line with round joins, faint area under it, 8px end-dot with a 2px
// surface ring, hairline solid gridlines one step off the surface, text in text
// tokens (never the series color). Hover/focus: a crosshair snaps to the nearest
// day and a tooltip shows the value (strong) then the date. Arrow keys move it.

import { useEffect, useMemo, useRef, useState } from "react";

const SERIES = "#338ced"; // palette slot 1 (dark step) — validated on this surface
const SURFACE = "var(--panel)";
const GRID = "var(--border)";
const H = 140;
const PAD = { top: 12, right: 12, bottom: 22, left: 44 };

export interface Point {
  t: string; // YYYY-MM-DD
  v: number;
}

function compact(n: number): string {
  const abs = Math.abs(n);
  if (abs < 10_000) return Math.round(n).toLocaleString("en-US");
  if (abs < 1_000_000) return `${Math.round(n / 100) / 10}K`;
  return `${Math.round(n / 100_000) / 10}M`;
}

function niceTicks(min: number, max: number, count = 3): number[] {
  if (min === max) {
    const pad = Math.max(1, Math.abs(min) * 0.05);
    min -= pad;
    max += pad;
  }
  const raw = (max - min) / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw;
  // Start at or below the minimum and keep going until a tick covers the maximum,
  // so no part of the line can rise above the top gridline.
  const ticks: number[] = [];
  for (let v = Math.floor(min / step) * step; ; v += step) {
    ticks.push(Math.round(v * 1e6) / 1e6);
    if (v >= max) break;
  }
  return ticks;
}

const dayLabel = (t: string) =>
  new Date(`${t}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

export function LineChart({ points, label }: { points: Point[]; label: string }) {
  const wrap = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(320);
  const [active, setActive] = useState<number | null>(null);

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.max(200, Math.floor(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const geo = useMemo(() => {
    const vals = points.map((p) => p.v);
    const ticks = niceTicks(Math.min(...vals), Math.max(...vals));
    const lo = ticks[0];
    const hi = ticks[ticks.length - 1];
    const iw = width - PAD.left - PAD.right;
    const ih = H - PAD.top - PAD.bottom;
    const x = (i: number) => PAD.left + (points.length === 1 ? iw / 2 : (i / (points.length - 1)) * iw);
    const y = (v: number) => PAD.top + ih - ((v - lo) / (hi - lo || 1)) * ih;
    const line = points.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p.v).toFixed(1)}`).join("");
    const area = `${line}L${x(points.length - 1).toFixed(1)},${PAD.top + ih}L${x(0).toFixed(1)},${PAD.top + ih}Z`;
    return { ticks, x, y, line, area, iw, ih };
  }, [points, width]);

  function nearest(clientX: number) {
    const rect = wrap.current!.getBoundingClientRect();
    const rel = clientX - rect.left - PAD.left;
    const i = points.length === 1 ? 0 : Math.round((rel / geo.iw) * (points.length - 1));
    return Math.min(points.length - 1, Math.max(0, i));
  }

  const last = points.length - 1;
  const shown = active ?? null;
  const tipLeft = shown !== null ? Math.min(Math.max(geo.x(shown) - 60, 0), width - 120) : 0;

  return (
    <div ref={wrap} style={{ position: "relative", width: "100%" }}>
      <svg
        width={width}
        height={H}
        role="img"
        aria-label={`${label}: ${points.length} days, latest ${compact(points[last].v)}`}
        tabIndex={0}
        onPointerMove={(e) => setActive(nearest(e.clientX))}
        onPointerLeave={() => setActive(null)}
        onFocus={() => setActive((a) => a ?? last)}
        onBlur={() => setActive(null)}
        onKeyDown={(e) => {
          if (e.key === "ArrowLeft") setActive((a) => Math.max(0, (a ?? last) - 1));
          else if (e.key === "ArrowRight") setActive((a) => Math.min(last, (a ?? last) + 1));
          else return;
          e.preventDefault();
        }}
        style={{ display: "block", outline: "none", touchAction: "pan-y" }}
      >
        {geo.ticks.map((t) => (
          <g key={t}>
            <line x1={PAD.left} x2={width - PAD.right} y1={geo.y(t)} y2={geo.y(t)} stroke={GRID} strokeWidth={1} />
            <text x={PAD.left - 6} y={geo.y(t)} dy="0.32em" textAnchor="end" fontSize={11} fill="var(--muted)">
              {compact(t)}
            </text>
          </g>
        ))}
        <text x={PAD.left} y={H - 6} fontSize={11} fill="var(--muted)">{dayLabel(points[0].t)}</text>
        {last > 0 && (
          <text x={width - PAD.right} y={H - 6} fontSize={11} fill="var(--muted)" textAnchor="end">{dayLabel(points[last].t)}</text>
        )}

        <path d={geo.area} fill={SERIES} opacity={0.12} />
        <path d={geo.line} fill="none" stroke={SERIES} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />

        {shown !== null && (
          <line x1={geo.x(shown)} x2={geo.x(shown)} y1={PAD.top} y2={PAD.top + geo.ih} stroke="var(--muted)" strokeWidth={1} />
        )}
        {[shown ?? last].map((i) => (
          <circle key={i} cx={geo.x(i)} cy={geo.y(points[i].v)} r={4} fill={SERIES} stroke={SURFACE} strokeWidth={2} />
        ))}
      </svg>

      {shown !== null && (
        <div
          role="status"
          style={{
            position: "absolute",
            top: 0,
            left: tipLeft,
            width: 120,
            pointerEvents: "none",
            background: "var(--panel-2)",
            border: "1px solid var(--border)",
            borderRadius: 8,
            padding: "6px 8px",
            fontSize: 12,
            boxShadow: "0 4px 12px rgba(0,0,0,.35)",
          }}
        >
          <div className="row" style={{ gap: 6 }}>
            <span style={{ width: 10, height: 2, background: SERIES, borderRadius: 1, flexShrink: 0 }} />
            <strong style={{ color: "var(--text)" }}>{points[shown].v.toLocaleString("en-US")}</strong>
          </div>
          <div className="muted">{dayLabel(points[shown].t)}</div>
        </div>
      )}
    </div>
  );
}
