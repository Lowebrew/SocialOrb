"use client";

// A form bound to a server action through useActionState, so the action's
// { error, ok } result is shown inline instead of the action failing silently.

import { useActionState, type CSSProperties, type ReactNode } from "react";
import { useFormStatus } from "react-dom";
import type { ActionResult } from "@/lib/shared/types";

type FormAction = (prev: ActionResult, formData: FormData) => Promise<ActionResult>;

export function ActionForm({
  action,
  children,
  className,
  style,
  showOk = false,
  confirm,
}: {
  action: FormAction;
  children: ReactNode;
  className?: string;
  style?: CSSProperties;
  showOk?: boolean;
  confirm?: string; // ask before submitting (destructive actions)
}) {
  const [state, formAction] = useActionState(action, {});
  return (
    <form
      action={formAction}
      className={className}
      style={style}
      onSubmit={confirm ? (e) => { if (!window.confirm(confirm)) e.preventDefault(); } : undefined}
    >
      {children}
      {state.error && (
        <div role="alert" style={{ fontSize: 11, marginTop: 4, color: "var(--danger)", flexBasis: "100%" }}>
          {state.error}
        </div>
      )}
      {showOk && state.ok && (
        <div style={{ fontSize: 11, marginTop: 4, color: "var(--ok)", flexBasis: "100%" }}>{state.ok}</div>
      )}
    </form>
  );
}

export function SubmitButton({
  children,
  className = "btn",
  pendingText,
}: {
  children: ReactNode;
  className?: string;
  pendingText?: string;
}) {
  const { pending } = useFormStatus();
  return (
    <button className={className} type="submit" disabled={pending}>
      {pending && pendingText ? pendingText : children}
    </button>
  );
}
