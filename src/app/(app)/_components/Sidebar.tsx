"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { logoutAction } from "@/app/actions/auth";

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

export function Sidebar({ user }: { user: { name: string; email: string; role: string } }) {
  const pathname = usePathname();
  return (
    <aside className="sidebar">
      <div className="brand">
        <span>🧌 SocialTroll</span>
      </div>
      <nav className="nav">
        {LINKS.filter((l) => !l.adminOnly || user.role === "admin").map((l) => {
          const active = pathname === l.href || pathname.startsWith(l.href + "/");
          return (
            <Link key={l.href} href={l.href} className={active ? "active" : ""}>
              {l.label}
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
          <Link className="btn secondary small" href="/change-password">Change password</Link>
          <form action={logoutAction}>
            <button className="btn secondary small" type="submit">Sign out</button>
          </form>
        </div>
      </div>
    </aside>
  );
}
