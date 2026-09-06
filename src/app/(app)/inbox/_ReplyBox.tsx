"use client";

import { useActionState, useState } from "react";
import { replyToInboxItemAction } from "@/app/actions/inbox";

interface Props {
  itemId: string;
  replied: boolean;
  replyText: string | null;
  selfHandle: string;
  disabled?: boolean;
}

export function ReplyBox({ itemId, replied, replyText, selfHandle, disabled }: Props) {
  const [state, formAction, pending] = useActionState(replyToInboxItemAction, {});
  const [open, setOpen] = useState(false);

  if (replied) {
    return (
      <div style={{ marginTop: 8, paddingLeft: 14, borderLeft: "2px solid var(--ok)" }}>
        <div className="muted" style={{ fontSize: 11 }}>
          ↳ <strong style={{ color: "var(--text)" }}>@{selfHandle}</strong> replied
        </div>
        <div style={{ fontSize: 13 }}>{replyText}</div>
      </div>
    );
  }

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
      <textarea name="body" placeholder="Write a reply…" style={{ minHeight: 60 }} required />
      <div className="row" style={{ marginTop: 6 }}>
        <button className="btn small" type="submit" disabled={pending}>
          {pending ? "Sending…" : "Send reply"}
        </button>
        <button type="button" className="btn secondary small" onClick={() => setOpen(false)}>Cancel</button>
      </div>
    </form>
  );
}
