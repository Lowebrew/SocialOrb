"use client";

import { useActionState, useState } from "react";
import { replyToInboxItemAction } from "@/app/actions/inbox";
import { dismissSuggestionAction } from "@/app/actions/ai";

// Reply to a conversation (the server sends it in answer to the newest message).
// Sent replies show in the conversation history above the box. A reply suggested
// by an AI assistant pre-fills the box; nothing is sent until a person sends it.
interface Props {
  itemId: string;
  selfHandle: string;
  disabled?: boolean;
  suggestion?: { text: string; by: string };
}

export function ReplyBox({ itemId, selfHandle, disabled, suggestion }: Props) {
  const [state, formAction, pending] = useActionState(replyToInboxItemAction, {});
  const [dismissState, dismissAction, dismissing] = useActionState(dismissSuggestionAction, {});
  const [open, setOpen] = useState(false);

  if (disabled) {
    return <div className="muted" style={{ fontSize: 12, marginTop: 6 }}>Replies not available on this network.</div>;
  }

  if (!open) {
    return (
      <div className="row" style={{ gap: 8, marginTop: 8, flexWrap: "wrap" }}>
        <button className="btn secondary small" onClick={() => setOpen(true)}>
          {suggestion ? "Review suggested reply" : "Reply"}
        </button>
        {suggestion && <span className="pill muted" title={`Suggested by ${suggestion.by}'s AI assistant`}>AI suggestion</span>}
      </div>
    );
  }

  return (
    <div style={{ marginTop: 8 }}>
      {suggestion && (
        <div className="muted" style={{ fontSize: 12, marginBottom: 4 }}>
          Suggested by {suggestion.by}&apos;s AI assistant. Check it before sending: it goes out as @{selfHandle}.
        </div>
      )}
      <form action={formAction}>
        {state?.error && <div className="errbox" style={{ marginBottom: 6 }}>{state.error}</div>}
        {state?.ok && <div className="okbox" style={{ marginBottom: 6 }}>{state.ok}</div>}
        <input type="hidden" name="id" value={itemId} />
        <textarea
          name="body"
          placeholder={`Reply as @${selfHandle}…`}
          style={{ minHeight: suggestion ? 100 : 60 }}
          defaultValue={suggestion?.text}
          required
        />
        <div className="row" style={{ marginTop: 6 }}>
          <button className="btn small" type="submit" disabled={pending}>
            {pending ? "Sending…" : "Send reply"}
          </button>
          <button type="button" className="btn secondary small" onClick={() => setOpen(false)}>Cancel</button>
        </div>
      </form>
      {suggestion && (
        <form action={dismissAction} style={{ marginTop: 6 }}>
          <input type="hidden" name="id" value={itemId} />
          <button type="submit" className="btn secondary small" disabled={dismissing}>Dismiss suggestion</button>
          {dismissState?.error && <div className="errbox" style={{ marginTop: 6 }}>{dismissState.error}</div>}
        </form>
      )}
    </div>
  );
}
