import Link from "next/link";
import type { Network } from "@/lib/shared/types";
import { requirePageContext } from "@/lib/auth/workspace";
import { loadWorkspaceAnalytics } from "@/lib/core/analytics";
import { compactNumber, parseRange, RANGE_DAYS, signed } from "@/lib/core/analytics-format";
import { formatDateTime } from "@/lib/time";
import { getViewerTimeZone } from "@/lib/viewer-time-zone";
import { NetChip } from "../_components/NetChip";
import { ActionForm, SubmitButton } from "../_components/ActionForm";
import { refreshMetricsAction } from "@/app/actions/analytics";
import { LineChart } from "./_LineChart";
import { truncate } from "@/lib/shared/text";

function Delta({ value, suffix }: { value: number | null; suffix: string }) {
  if (value === null) return <div className="muted" style={{ fontSize: 12 }}>no change data yet</div>;
  const up = value > 0;
  const color = value === 0 ? "var(--muted)" : up ? "var(--ok)" : "var(--danger)";
  return (
    <div style={{ fontSize: 12, color }}>
      {value === 0 ? "— " : up ? "▲ " : "▼ "}
      {signed(value)} <span className="muted">{suffix}</span>
    </div>
  );
}

export default async function AnalyticsPage({ searchParams }: { searchParams: Promise<{ range?: string }> }) {
  const { workspaceId } = await requirePageContext();
  const tz = await getViewerTimeZone();
  const range = parseRange((await searchParams).range);
  const data = await loadWorkspaceAnalytics(workspaceId, range);
  const suffix = `vs ${range} days ago`;
  const top = data.topPosts.slice(0, 10);

  return (
    <>
      <div className="pagehead">
        <div className="spread">
          <div>
            <h1>Analytics</h1>
            <p>Followers over time and engagement on your posts. Honest about what each network exposes.</p>
          </div>
          <ActionForm action={refreshMetricsAction} showOk style={{ textAlign: "right" }}>
            <SubmitButton pendingText="Refreshing…">Refresh metrics</SubmitButton>
          </ActionForm>
        </div>
      </div>

      {/* Filters: one row, above everything they scope. */}
      <div className="spread" style={{ marginBottom: 16, flexWrap: "wrap", gap: 8 }}>
        <div className="row" style={{ gap: 6 }} role="group" aria-label="Date range">
          {RANGE_DAYS.map((d) => (
            <Link
              key={d}
              href={`/analytics?range=${d}`}
              className={`btn small ${d === range ? "" : "secondary"}`}
              aria-current={d === range ? "true" : undefined}
            >
              Last {d} days
            </Link>
          ))}
        </div>
        <div className="row" style={{ gap: 6 }}>
          <a className="btn secondary small" href={`/api/analytics/export?type=accounts&range=${range}`}>Export followers CSV</a>
          <a className="btn secondary small" href={`/api/analytics/export?type=posts&range=${range}`}>Export posts CSV</a>
        </div>
      </div>

      <div className="grid cols-4" style={{ marginBottom: 20 }}>
        <div className="card stat">
          <div className="num">{compactNumber(data.totals.followers)}</div>
          <div className="label">Total followers (tracked)</div>
          <Delta value={data.totals.followersDelta} suffix={suffix} />
        </div>
        <div className="card stat">
          <div className="num">{compactNumber(data.totals.postsPublished)}</div>
          <div className="label">Posts published</div>
          <div className="muted" style={{ fontSize: 12 }}>last {range} days</div>
        </div>
        <div className="card stat">
          <div className="num">{compactNumber(data.totals.interactions)}</div>
          <div className="label">Interactions</div>
          <div className="muted" style={{ fontSize: 12 }}>likes + replies + reposts</div>
        </div>
        <div className="card stat">
          <div className="num">{data.accounts.length}</div>
          <div className="label">Accounts tracked</div>
          <div className="muted" style={{ fontSize: 12 }}>synced every 6 hours</div>
        </div>
      </div>

      <h2>Followers by account</h2>
      {data.accounts.length === 0 ? (
        <div className="notice">No accounts connected.</div>
      ) : (
        <div className="grid cols-2" style={{ marginBottom: 24 }}>
          {data.accounts.map((a) => (
            <div key={a.id} className="card">
              <div className="spread" style={{ alignItems: "flex-start" }}>
                <div>
                  <div className="row" style={{ gap: 6 }}>
                    <NetChip network={a.network as Network} />
                    <span className="muted" style={{ fontSize: 12 }}>@{a.handle}</span>
                  </div>
                  <div style={{ fontSize: 24, fontWeight: 600, marginTop: 6 }}>
                    {a.latestFollowers != null ? compactNumber(a.latestFollowers) : "—"}
                    <span className="muted" style={{ fontSize: 12, fontWeight: 400 }}> followers</span>
                  </div>
                  {a.supported && <Delta value={a.change?.delta ?? null} suffix={suffix} />}
                </div>
                {a.latestPosts != null && (
                  <div className="muted" style={{ fontSize: 12, textAlign: "right" }}>
                    {compactNumber(a.latestPosts)} posts
                  </div>
                )}
              </div>
              {!a.supported ? (
                <p className="muted" style={{ fontSize: 12 }}>This network doesn&apos;t expose analytics on the current plan.</p>
              ) : a.followers.length < 2 ? (
                <p className="muted" style={{ fontSize: 12 }}>
                  Not enough history yet — metrics are collected every 6 hours (or click Refresh metrics).
                </p>
              ) : (
                <>
                  <div style={{ marginTop: 10 }}>
                    <LineChart points={a.followers} label={`${a.displayName} followers`} />
                  </div>
                  <details style={{ marginTop: 6 }}>
                    <summary className="muted" style={{ fontSize: 12, cursor: "pointer" }}>Show data</summary>
                    <table style={{ fontSize: 12, marginTop: 6 }}>
                      <thead><tr><th>Day (UTC)</th><th style={{ textAlign: "right" }}>Followers</th></tr></thead>
                      <tbody>
                        {[...a.followers].reverse().map((p) => (
                          <tr key={p.t}><td>{p.t}</td><td style={{ textAlign: "right" }}>{p.v.toLocaleString("en-US")}</td></tr>
                        ))}
                      </tbody>
                    </table>
                  </details>
                </>
              )}
            </div>
          ))}
        </div>
      )}

      <div className="card">
        <h2>Top posts</h2>
        <p className="muted" style={{ marginTop: -6, fontSize: 12 }}>
          Published in the last {range} days, ranked by interactions summed across networks. Engagement
          refreshes with the metrics sync for 30 days after posting. Bluesky, Reddit, Facebook,
          Instagram and YouTube report engagement; X (free tier) and TikTok don&apos;t.
        </p>
        {top.length === 0 ? (
          <p className="muted">No posts published in this range.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Post</th><th>Networks</th>
                <th style={{ textAlign: "right" }}>Likes</th>
                <th style={{ textAlign: "right" }}>Replies</th>
                <th style={{ textAlign: "right" }}>Reposts</th>
                <th style={{ textAlign: "right" }}>Views</th>
                <th style={{ textAlign: "right" }}>Interactions</th>
              </tr>
            </thead>
            <tbody>
              {top.map((p) => (
                <tr key={p.postId}>
                  <td style={{ maxWidth: 280 }}>
                    <div>{truncate(p.body, 80)}</div>
                    <div className="muted" style={{ fontSize: 11 }}>
                      {formatDateTime(p.publishedAt, tz)}
                      {p.permalinks.map((l) => (
                        <span key={l.url}> · <a href={l.url} target="_blank" rel="noreferrer">{l.network}</a></span>
                      ))}
                    </div>
                  </td>
                  <td>
                    <div className="row" style={{ flexWrap: "wrap", gap: 4 }}>
                      {p.networks.map((n) => <NetChip key={n} network={n} />)}
                    </div>
                  </td>
                  <td style={{ textAlign: "right" }}>{compactNumber(p.likes)}</td>
                  <td style={{ textAlign: "right" }}>{compactNumber(p.replies)}</td>
                  <td style={{ textAlign: "right" }}>{compactNumber(p.reposts)}</td>
                  <td style={{ textAlign: "right" }}>{p.views != null ? compactNumber(p.views) : <span className="muted">—</span>}</td>
                  <td style={{ textAlign: "right" }}><strong>{compactNumber(p.interactions)}</strong></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}
