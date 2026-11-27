"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { logoutAction } from "@/app/actions/auth";
import { switchWorkspaceAction } from "@/app/actions/workspaces";

const LINKS = [
  { href: "/dashboard", label: "Dashboard" },
  { href: "/compose", label: "Compose" },
  { href: "/posts", label: "Posts & Approvals" },
  { href: "/calendar", label: "Calendar" },
  { href: "/inbox", label: "Inbox" },
  { href: "/analytics", label: "Analytics" },
  { href: "/accounts", label: "Accounts" },
  { href: "/team", label: "Team", adminOnly: true },
  { href: "/audit", label: "Audit log", adminOnly: true },
];

// Badge counts: open inbox items assigned to you; posts awaiting your approval.
function useNotifications(pathname: string) {
  const [counts, setCounts] = useState<{ inbox: number; approvals: number }>({ inbox: 0, approvals: 0 });
  useEffect(() => {
    let cancelled = false;
    const load = () =>
      fetch("/api/notifications", { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .then((c) => { if (c && !cancelled) setCounts(c); })
        .catch(() => {});
    load();
    const t = setInterval(load, 60_000);
    return () => { cancelled = true; clearInterval(t); };
  }, [pathname]);
  return counts;
}

export function Sidebar({
  user,
  workspaces,
  currentWorkspaceId,
  sourceUrl,
}: {
  user: { name: string; email: string; role: string };
  workspaces: { id: string; name: string; role: string }[];
  currentWorkspaceId: string;
  sourceUrl?: string; // SOURCE_CODE_URL (AGPL-3.0 source offer)
}) {
  const pathname = usePathname();
  const counts = useNotifications(pathname);
  const badge: Record<string, { n: number; label: string }> = {
    "/inbox": { n: counts.inbox, label: "assigned to you" },
    "/posts": { n: counts.approvals, label: "awaiting approval" },
  };
  return (
    <aside className="sidebar">
      <div className="brand">
        <span>🧌 SocialTroll</span>
      </div>
      {workspaces.length > 0 && (
        <div style={{ padding: "0 12px 12px" }}>
          <form action={switchWorkspaceAction}>
            <label htmlFor="ws-switch" className="muted" style={{ fontSize: 11, margin: "0 0 4px", textTransform: "uppercase", letterSpacing: ".04em" }}>
              Workspace
            </label>
            <select
              id="ws-switch"
              name="workspaceId"
              defaultValue={currentWorkspaceId}
              onChange={(e) => e.currentTarget.form?.requestSubmit()}
              style={{ fontSize: 13 }}
            >
              {workspaces.map((w) => (
                <option key={w.id} value={w.id}>{w.name}</option>
              ))}
            </select>
            <noscript><button className="btn secondary small" type="submit">Switch</button></noscript>
          </form>
          {user.role === "admin" && (
            <Link href="/workspaces/new" style={{ fontSize: 12, display: "inline-block", marginTop: 6 }}>+ New workspace</Link>
          )}
        </div>
      )}
      <nav className="nav">
        {LINKS.filter((l) => !l.adminOnly || user.role === "admin").map((l) => {
          const active = pathname === l.href || pathname.startsWith(l.href + "/");
          return (
            <Link key={l.href} href={l.href} className={active ? "active" : ""}>
              {l.label}
              {badge[l.href]?.n > 0 && (
                <span
                  className="pill warn"
                  // On the highlighted (blue) item, amber-on-blue is unreadable: use the item's own text colour.
                  style={{ marginLeft: 6, padding: "0 6px", fontSize: 11, ...(active ? { color: "inherit", borderColor: "currentColor", background: "transparent" } : {}) }}
                  title={`${badge[l.href].n} ${badge[l.href].label}`}
                  aria-label={`${badge[l.href].n} ${badge[l.href].label}`}
                >
                  {badge[l.href].n}
                </span>
              )}
            </Link>
          );
        })}
      </nav>
      <div className="sidebar-footer">
        <div style={{ marginBottom: 8 }}>
          <div style={{ color: "var(--text)", fontWeight: 600 }}>{user.name}</div>
          <div>{user.email}</div>
          <span className="pill muted" style={{ marginTop: 4 }}>{user.role}</span>
        </div>
        <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
          <Link className="btn secondary small" href="/settings">Settings</Link>
          <form action={logoutAction}>
            <button className="btn secondary small" type="submit">Sign out</button>
          </form>
        </div>
        {sourceUrl && (
          <div style={{ marginTop: 10, fontSize: 11 }}>
            <a href={sourceUrl} target="_blank" rel="noreferrer">Source code</a>
            <span className="muted"> · AGPL-3.0</span>
          </div>
        )}
      </div>
    </aside>
  );
}
