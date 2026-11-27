"use client";

import { useActionState } from "react";
import { changePasswordAction } from "@/app/actions/account";

export function ChangePasswordForm() {
  const [state, formAction, pending] = useActionState(changePasswordAction, {});
  return (
    <form action={formAction}>
      {state?.error && <div className="errbox">{state.error}</div>}
      {state?.ok && <div className="okbox">{state.ok}</div>}
      <label htmlFor="current">Current password</label>
      <input id="current" name="current" type="password" autoComplete="current-password" required />
      <label htmlFor="next">New password (at least 10 characters)</label>
      <input id="next" name="next" type="password" autoComplete="new-password" minLength={10} required />
      <label htmlFor="confirm">Confirm new password</label>
      <input id="confirm" name="confirm" type="password" autoComplete="new-password" minLength={10} required />
      <button className="btn" type="submit" disabled={pending} style={{ marginTop: 18, width: "100%", justifyContent: "center" }}>
        {pending ? "Saving…" : "Change password"}
      </button>
    </form>
  );
}
