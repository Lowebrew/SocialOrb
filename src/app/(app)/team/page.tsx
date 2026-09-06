import { redirect } from "next/navigation";
import { prisma } from "@/lib/db/client";
import { getSessionUser } from "@/lib/auth/session";
import { can, ROLES } from "@/lib/auth/permissions";
import { UserForm } from "./_UserForm";
import { updateRoleAction, deleteUserAction } from "@/app/actions/users";

const ROLE_PILL: Record<string, string> = { admin: "ok", approver: "warn", editor: "muted", viewer: "muted" };

export default async function TeamPage() {
  const me = await getSessionUser();
  if (!me) redirect("/login");
  // Admin-only page.
  if (!can(me.role, "manage_users")) {
    return (
      <>
        <div className="pagehead"><h1>Team</h1></div>
        <div className="notice warn">Only admins can manage team members.</div>
      </>
    );
  }

  const users = await prisma.user.findMany({ orderBy: { createdAt: "asc" } });

  return (
    <>
      <div className="pagehead">
        <h1>Team</h1>
        <p>Invite members and manage roles. {users.length} member(s).</p>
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
                        <form action={updateRoleAction} className="row" style={{ gap: 6 }}>
                          <input type="hidden" name="userId" value={u.id} />
                          <select name="role" defaultValue={u.role} style={{ width: "auto" }}>
                            {ROLES.map((r) => <option key={r} value={r}>{r}</option>)}
                          </select>
                          <button className="btn secondary small" type="submit">Save</button>
                        </form>
                      )}
                    </td>
                    <td>
                      {!self && (
                        <form action={deleteUserAction}>
                          <input type="hidden" name="userId" value={u.id} />
                          <button className="btn danger small" type="submit">Remove</button>
                        </form>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <div className="card">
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
