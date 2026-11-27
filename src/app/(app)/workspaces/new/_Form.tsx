"use client";

import { useActionState } from "react";
import { createWorkspaceAction } from "@/app/actions/workspaces";

export function NewWorkspaceForm() {
  const [state, formAction, pending] = useActionState(createWorkspaceAction, {});
  return (
    <form action={formAction}>
      {state?.error && <div className="errbox">{state.error}</div>}
      <label htmlFor="name">Name</label>
      <input id="name" name="name" maxLength={80} placeholder="e.g. Acme Bakery" required />
      <p className="muted" style={{ fontSize: 12, marginTop: 4 }}>
        You&apos;ll be its admin. Next, connect its accounts and invite its team (existing accounts can be added by email).
      </p>
      <button className="btn" type="submit" disabled={pending} style={{ marginTop: 14 }}>
        {pending ? "Creating…" : "Create workspace"}
      </button>
    </form>
  );
}
