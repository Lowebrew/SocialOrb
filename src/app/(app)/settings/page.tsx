import Link from "next/link";
import { headers } from "next/headers";
import { prisma } from "@/lib/db/client";
import { can } from "@/lib/auth/permissions";
import { requirePageContext } from "@/lib/auth/workspace";
import { isEmailConfigured } from "@/lib/notify/mailer";
import { ActionForm, SubmitButton } from "../_components/ActionForm";
import { sendTestEmailAction, updateNotificationPrefsAction } from "@/app/actions/account";
import { revokeTokenAction } from "@/app/actions/ai";
import { isAiAccessEnabled } from "@/lib/ai/tokens";
import { formatDateTime } from "@/lib/time";
import { getViewerTimeZone } from "@/lib/viewer-time-zone";
import { TokenForm } from "./_TokenForm";

// Where assistants connect: PUBLIC_BASE_URL if set, else the address this page was opened at.
async function mcpEndpoint(): Promise<string> {
  const base = process.env.PUBLIC_BASE_URL?.trim().replace(/\/+$/, "");
  if (base) return `${base}/api/mcp`;
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "localhost:3000";
  const proto = h.get("x-forwarded-proto") ?? (host.startsWith("localhost") ? "http" : "https");
  return `${proto}://${host}/api/mcp`;
}

export default async function SettingsPage() {
  const { user, workspaceId, workspaceName } = await requirePageContext();
  const aiOn = isAiAccessEnabled();
  const [me, memberships] = await Promise.all([
    prisma.user.findUniqueOrThrow({
      where: { id: user.id },
      select: { email: true, emailOnAssign: true, emailOnApproval: true, emailOnPostResult: true },
    }),
    prisma.workspaceMember.findMany({ where: { userId: user.id }, select: { role: true } }),
  ]);
  const [tokens, workspace, tz, endpoint] = aiOn
    ? await Promise.all([
        prisma.apiToken.findMany({
          where: { userId: user.id },
          orderBy: { createdAt: "desc" },
          take: 50,
          include: { workspace: { select: { name: true } } },
        }),
        prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId }, select: { aiAccess: true } }),
        getViewerTimeZone(),
        mcpEndpoint(),
      ])
    : [[], null, "UTC", ""];
  const now = new Date();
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
        <p>Your email notifications, password and AI assistant access.</p>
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

        {aiOn && (
          <div className="card">
            <h3 style={{ marginTop: 0 }}>AI assistants</h3>
            <p className="muted" style={{ marginTop: 0, fontSize: 13 }}>
              An access token lets an AI assistant such as Claude Code work in SocialOrb as you: read posts, the inbox and
              analytics, write drafts, submit them for approval and suggest replies. It can&apos;t publish, schedule, approve or
              send anything. Revoke a token to cut it off; changing your password revokes them all.
            </p>
            {workspace?.aiAccess ? (
              <TokenForm workspaceName={workspaceName} endpoint={endpoint} />
            ) : (
              <div className="notice">AI assistants aren&apos;t allowed in {workspaceName}. An admin can allow them under Team.</div>
            )}
            {tokens.length > 0 && (
              <table style={{ marginTop: 14, fontSize: 13 }}>
                <thead>
                  <tr><th>Token</th><th>Workspace</th><th>Last used</th><th></th></tr>
                </thead>
                <tbody>
                  {tokens.map((t) => {
                    const state = t.revokedAt ? "revoked" : t.expiresAt <= now ? "expired" : null;
                    return (
                      <tr key={t.id} style={{ opacity: state ? 0.6 : 1 }}>
                        <td>
                          <div>{t.name}</div>
                          <div className="muted" style={{ fontSize: 11 }}>
                            …{t.hint} · {state ?? `expires ${formatDateTime(t.expiresAt, tz)}`}
                          </div>
                        </td>
                        <td>{t.workspace.name}</td>
                        <td className="muted">{t.lastUsedAt ? formatDateTime(t.lastUsedAt, tz) : "never"}</td>
                        <td>
                          {!state && (
                            <ActionForm action={revokeTokenAction} confirm={`Revoke "${t.name}"? Assistants using it stop working.`}>
                              <input type="hidden" name="tokenId" value={t.id} />
                              <SubmitButton className="btn danger small">Revoke</SubmitButton>
                            </ActionForm>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        )}

        <div className="card">
          <h3 style={{ marginTop: 0 }}>Password</h3>
          <p className="muted" style={{ marginTop: 0, fontSize: 13 }}>Changing your password signs out your other sessions.</p>
          <Link className="btn secondary small" href="/change-password">Change password</Link>
        </div>
      </div>
    </>
  );
}
