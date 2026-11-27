"use client";

import { useActionState, useState } from "react";
import { replyToInboxItemAction } from "@/app/actions/inbox";

// Reply to a conversation (the server sends it in answer to the newest message).
// Sent replies show in the conversation history above the box.
interface Props {
  itemId: string;
  selfHandle: string;
  disabled?: boolean;
}

export function ReplyBox({ itemId, selfHandle, disabled }: Props) {
  const [state, formAction, pending] = useActionState(replyToInboxItemAction, {});
  const [open, setOpen] = useState(false);

  if (disabled) {
    return <div className="muted" style={{ fontSize: 12, marginTop: 6 }}>Replies not available on this network.</div>;
  }

  if (!open) {
    return (
      <button className="btn secondary small" style={{ marginTop: 8 }} onClick={() => setOpen(true)}>
        Reply
      </button>
    );
  }

  return (
    <form action={formAction} style={{ marginTop: 8 }}>
      {state?.error && <div className="errbox" style={{ marginBottom: 6 }}>{state.error}</div>}
      {state?.ok && <div className="okbox" style={{ marginBottom: 6 }}>{state.ok}</div>}
      <input type="hidden" name="id" value={itemId} />
      <textarea name="body" placeholder={`Reply as @${selfHandle}…`} style={{ minHeight: 60 }} required />
      <div className="row" style={{ marginTop: 6 }}>
        <button className="btn small" type="submit" disabled={pending}>
          {pending ? "Sending…" : "Send reply"}
        </button>
        <button type="button" className="btn secondary small" onClick={() => setOpen(false)}>Cancel</button>
      </div>
    </form>
  );
}
