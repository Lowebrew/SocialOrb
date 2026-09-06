"use client";

import { useActionState } from "react";
import { loginAction } from "@/app/actions/auth";

export default function LoginPage() {
  const [state, formAction, pending] = useActionState(loginAction, {});

  return (
    <div className="login-wrap">
      <div className="card login-card">
        <div className="brand" style={{ padding: "0 0 6px" }}>
          🧌 SocialTroll
        </div>
        <p className="muted" style={{ marginTop: 0 }}>
          Sign in to manage your social presence.
        </p>
        {state?.error && <div className="errbox">{state.error}</div>}
        <form action={formAction}>
          <label htmlFor="email">Email</label>
          <input id="email" name="email" type="email" autoComplete="username" required />
          <label htmlFor="password">Password</label>
          <input id="password" name="password" type="password" autoComplete="current-password" required />
          <button className="btn" type="submit" disabled={pending} style={{ marginTop: 18, width: "100%", justifyContent: "center" }}>
            {pending ? "Signing in…" : "Sign in"}
          </button>
        </form>
        <p className="muted" style={{ fontSize: 12, marginTop: 16 }}>
          Invite-only — accounts are created by an admin (no self-signup).
        </p>
      </div>
    </div>
  );
}
