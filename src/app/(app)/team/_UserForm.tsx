"use client";

import { useActionState } from "react";
import { createUserAction } from "@/app/actions/users";
import { ROLES } from "@/lib/auth/permissions";

export function UserForm() {
  const [state, formAction, pending] = useActionState(createUserAction, {});
  return (
    <form action={formAction}>
      {state?.error && <div className="errbox">{state.error}</div>}
      {state?.ok && <div className="okbox">{state.ok}</div>}

      <label htmlFor="email">Email</label>
      <input id="email" name="email" type="email" required />

      <label htmlFor="name">Name (new accounts)</label>
      <input id="name" name="name" />

      <label htmlFor="role">Role</label>
      <select id="role" name="role" defaultValue="editor">
        {ROLES.map((r) => (
          <option key={r} value={r}>{r}</option>
        ))}
      </select>

      <label htmlFor="password">Temporary password (new accounts)</label>
      <input id="password" name="password" type="text" placeholder="min 8 chars — share securely" />
      <p className="muted" style={{ fontSize: 12, marginTop: 4 }}>
        Invite-only: for a new account you set a temporary password and share it out-of-band; they
        choose their own at first sign-in. Someone who already has an account (e.g. in another
        workspace) is simply added here — leave name and password empty.
      </p>

      <button className="btn" type="submit" disabled={pending} style={{ marginTop: 14 }}>
        {pending ? "Inviting…" : "Invite member"}
      </button>
    </form>
  );
}
