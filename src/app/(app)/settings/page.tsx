import Link from "next/link";
import { prisma } from "@/lib/db/client";
import { can } from "@/lib/auth/permissions";
import { requirePageContext } from "@/lib/auth/workspace";
import { isEmailConfigured } from "@/lib/notify/mailer";
import { ActionForm, SubmitButton } from "../_components/ActionForm";
import { sendTestEmailAction, updateNotificationPrefsAction } from "@/app/actions/account";

export default async function SettingsPage() {
  const { user } = await requirePageContext();
  const [me, memberships] = await Promise.all([
    prisma.user.findUniqueOrThrow({
      where: { id: user.id },
      select: { email: true, emailOnAssign: true, emailOnApproval: true, emailOnPostResult: true },
    }),
    prisma.workspaceMember.findMany({ where: { userId: user.id }, select: { role: true } }),
  ]);
  const approver = memberships.some((m) => can(m.role, "approve"));
  const emailOn = isEmailConfigured();

  const box = (name: string, checked: boolean, label: string, hint: string) => (
    <label className="row" style={{ gap: 10, alignItems: "flex-start", marginBottom: 12, cursor: "pointer" }}>
      <input type="checkbox" name={name} defaultChecked={checked} style={{ width: "auto", marginTop: 3 }} />
      <span>
        <span style={{ fontWeight: 600 }}>{label}</span>
        <br />
        <span className="muted" style={{ fontSize: 12 }}>{hint}</span>
      </span>
    </label>
  );

  return (
    <>
      <div className="pagehead">
        <h1>Settings</h1>
        <p>Your email notifications and password. These apply in every workspace you belong to.</p>
      </div>

      <div className="grid" style={{ gap: 16, maxWidth: 640 }}>
        <div className="card">
          <h3 style={{ marginTop: 0 }}>Email notifications</h3>
          {emailOn ? (
            <p className="muted" style={{ marginTop: 0, fontSize: 13 }}>Sent to {me.email}. You&apos;re never emailed about your own actions.</p>
          ) : (
            <div className="notice warn" style={{ marginBottom: 12 }}>
              Email isn&apos;t set up on this server yet, so nothing is sent. An admin can enable it by setting
              {" "}<code>SMTP_HOST</code> (and the other SMTP settings) in <code>.env</code>. Your choices below are kept for when it is.
            </div>
          )}
          <ActionForm action={updateNotificationPrefsAction} showOk>
            {box("emailOnAssign", me.emailOnAssign, "A conversation is assigned to me", "Someone assigns you an inbox conversation.")}
            {box(
              "emailOnApproval",
              me.emailOnApproval,
              "A post needs my approval",
              approver ? "Someone submits a post for approval in a workspace where you approve." : "Only sent in workspaces where you're an approver or admin.",
            )}
            {box("emailOnPostResult", me.emailOnPostResult, "Updates on my posts", "Your post is approved or rejected, or fails to publish after its retries.")}
            <SubmitButton pendingText="Saving…">Save</SubmitButton>
          </ActionForm>
          {emailOn && (
            <ActionForm action={sendTestEmailAction} showOk style={{ marginTop: 12 }}>
              <SubmitButton className="btn secondary small" pendingText="Sending…">Send me a test email</SubmitButton>
            </ActionForm>
          )}
        </div>

        <div className="card">
          <h3 style={{ marginTop: 0 }}>Password</h3>
          <p className="muted" style={{ marginTop: 0, fontSize: 13 }}>Changing your password signs out your other sessions.</p>
          <Link className="btn secondary small" href="/change-password">Change password</Link>
        </div>
      </div>
    </>
  );
}
