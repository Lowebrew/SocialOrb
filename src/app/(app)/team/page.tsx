import { prisma } from "@/lib/db/client";
import { can, ROLES } from "@/lib/auth/permissions";
import { requirePageContext } from "@/lib/auth/workspace";
import { ActionForm, SubmitButton } from "../_components/ActionForm";
import { UserForm } from "./_UserForm";
import { updateRoleAction, deleteUserAction, resetPasswordAction } from "@/app/actions/users";
import { renameWorkspaceAction } from "@/app/actions/workspaces";
import { setWorkspaceAiAccessAction } from "@/app/actions/ai";
import { isAiAccessEnabled } from "@/lib/ai/tokens";

const ROLE_PILL: Record<string, string> = { admin: "ok", approver: "warn", editor: "muted", viewer: "muted" };

export default async function TeamPage() {
  const { user: me, workspaceId, workspaceName, role } = await requirePageContext();
  // Admin-only page.
  if (!can(role, "manage_users")) {
    return (
      <>
        <div className="pagehead"><h1>Team</h1></div>
        <div className="notice warn">Only admins can manage team members.</div>
      </>
    );
  }

  // Members of this workspace, with their per-workspace role.
  const members = await prisma.workspaceMember.findMany({
    where: { workspaceId },
    include: { user: true },
    orderBy: { user: { createdAt: "asc" } },
  });
  const users = members.map((m) => ({ ...m.user, role: m.role || m.user.role }));
  const workspace = isAiAccessEnabled()
    ? await prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId }, select: { aiAccess: true } })
    : null;

  return (
    <>
      <div className="pagehead">
        <h1>Team</h1>
        <p>Members of <strong>{workspaceName}</strong>: invite people and manage roles. {users.length} member(s).</p>
      </div>

      <div className="grid cols-2">
        <div className="card">
          <h2>Members</h2>
          <table>
            <thead>
              <tr><th>Member</th><th>Role</th><th></th></tr>
            </thead>
            <tbody>
              {users.map((u) => {
                const self = u.id === me.id;
                return (
                  <tr key={u.id}>
                    <td>
                      <div>{u.name}{self && <span className="muted"> (you)</span>}</div>
                      <div className="muted" style={{ fontSize: 12 }}>{u.email}</div>
                    </td>
                    <td>
                      {self ? (
                        <span className={`pill ${ROLE_PILL[u.role] ?? "muted"}`}>{u.role}</span>
                      ) : (
                        <ActionForm action={updateRoleAction} className="row" style={{ gap: 6, flexWrap: "wrap" }}>
                          <input type="hidden" name="userId" value={u.id} />
                          <select name="role" defaultValue={u.role} style={{ width: "auto" }}>
                            {ROLES.map((r) => <option key={r} value={r}>{r}</option>)}
                          </select>
                          <SubmitButton className="btn secondary small">Save</SubmitButton>
                        </ActionForm>
                      )}
                    </td>
                    <td>
                      {!self && (
                        <div style={{ display: "grid", gap: 6 }}>
                          <ActionForm action={resetPasswordAction} showOk className="row" style={{ gap: 4, flexWrap: "wrap" }}>
                            <input type="hidden" name="userId" value={u.id} />
                            <input
                              name="password"
                              type="password"
                              autoComplete="new-password"
                              placeholder="New temporary password"
                              minLength={8}
                              required
                              style={{ width: 170, padding: "4px 8px", fontSize: 12 }}
                            />
                            <SubmitButton className="btn secondary small">Reset password</SubmitButton>
                          </ActionForm>
                          <ActionForm action={deleteUserAction} confirm={`Remove ${u.name} from this workspace?`}>
                            <input type="hidden" name="userId" value={u.id} />
                            <SubmitButton className="btn danger small">Remove</SubmitButton>
                          </ActionForm>
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <div className="card">
          <h2>Workspace</h2>
          <ActionForm action={renameWorkspaceAction} showOk className="row" style={{ gap: 6, flexWrap: "wrap", marginBottom: 18 }}>
            <input name="name" defaultValue={workspaceName} maxLength={80} aria-label="Workspace name" style={{ flex: 1, minWidth: 180 }} required />
            <SubmitButton className="btn secondary small">Rename</SubmitButton>
          </ActionForm>
          {workspace && (
            <div style={{ marginBottom: 18 }}>
              <h2>AI assistants</h2>
              <p className="muted" style={{ fontSize: 13, marginTop: 0 }}>
                {workspace.aiAccess ? "Allowed. Members can create access tokens under Settings." : "Blocked. Allow it to let members connect an AI assistant, such as Claude Code, under Settings."}
                {" "}Assistants can only write drafts, submit them for approval and suggest replies, within each member&apos;s role.
                This workspace&apos;s posts and messages are shared with the AI service a member connects.
              </p>
              <ActionForm action={setWorkspaceAiAccessAction} showOk>
                <input type="hidden" name="enabled" value={workspace.aiAccess ? "0" : "1"} />
                <SubmitButton className={`btn small ${workspace.aiAccess ? "danger" : "secondary"}`}>
                  {workspace.aiAccess ? "Block AI assistants" : "Allow AI assistants"}
                </SubmitButton>
              </ActionForm>
            </div>
          )}
          <h2>Invite a member</h2>
          <UserForm />
          <div className="notice" style={{ marginTop: 16 }}>
            <strong>Roles:</strong> viewer (read-only) · editor (compose &amp; publish) · approver
            (+ approve posts) · admin (+ manage accounts &amp; team).
          </div>
        </div>
      </div>
    </>
  );
}
