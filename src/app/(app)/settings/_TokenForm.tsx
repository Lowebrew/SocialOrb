"use client";

import { useActionState, useState } from "react";
import { createTokenAction } from "@/app/actions/ai";
import { TOKEN_LIFETIMES_DAYS } from "@/lib/ai/token-options";

// Creates an access token and shows it once, with the command to connect Claude Code.
export function TokenForm({ workspaceName, endpoint }: { workspaceName: string; endpoint: string }) {
  const [state, formAction, pending] = useActionState(createTokenAction, {});
  const [copied, setCopied] = useState("");
  const command = state.token
    ? `claude mcp add --transport http socialorb ${endpoint} --header "Authorization: Bearer ${state.token}"`
    : "";
  const copy = async (what: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(what);
    } catch {
      setCopied("");
    }
  };

  return (
    <div>
      <form action={formAction} className="row" style={{ gap: 6, flexWrap: "wrap", alignItems: "flex-end" }}>
        <label style={{ flex: 1, minWidth: 160 }}>
          <span style={{ fontSize: 12 }}>Name</span>
          <input name="name" maxLength={60} placeholder="e.g. Claude Code on my laptop" required />
        </label>
        <label>
          <span style={{ fontSize: 12 }}>Expires after</span>
          <select name="days" defaultValue="30" style={{ width: "auto" }}>
            {TOKEN_LIFETIMES_DAYS.map((d) => (
              <option key={d} value={d}>{d === 365 ? "1 year" : `${d} days`}</option>
            ))}
          </select>
        </label>
        <button className="btn small" type="submit" disabled={pending}>{pending ? "Creating…" : "Create token"}</button>
      </form>
      <p className="muted" style={{ fontSize: 12, margin: "6px 0 0" }}>For the {workspaceName} workspace, with your role there.</p>
      {state.error && <div className="errbox" style={{ marginTop: 8 }}>{state.error}</div>}
      {state.token && (
        <div className="notice warn" style={{ marginTop: 10 }}>
          <strong>Copy this token now. It won&apos;t be shown again.</strong>
          <code style={{ display: "block", wordBreak: "break-all", margin: "6px 0" }}>{state.token}</code>
          <button type="button" className="btn secondary small" onClick={() => copy("token", state.token!)}>
            {copied === "token" ? "Copied" : "Copy token"}
          </button>
          <p style={{ fontSize: 12, marginBottom: 4 }}>To connect Claude Code, run:</p>
          <code style={{ display: "block", wordBreak: "break-all", fontSize: 12 }}>{command}</code>
          <button type="button" className="btn secondary small" style={{ marginTop: 6 }} onClick={() => copy("command", command)}>
            {copied === "command" ? "Copied" : "Copy command"}
          </button>
        </div>
      )}
    </div>
  );
}
