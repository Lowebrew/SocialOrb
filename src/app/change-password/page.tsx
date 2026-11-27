import Link from "next/link";
import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth/session";
import { ChangePasswordForm } from "./_Form";

export default async function ChangePasswordPage() {
  const user = await getSessionUser();
  if (!user) redirect("/api/auth/signout");

  return (
    <div className="login-wrap">
      <div className="card login-card">
        <div className="brand" style={{ padding: "0 0 6px" }}>🧌 SocialTroll</div>
        <h2 style={{ margin: "4px 0 6px" }}>Change password</h2>
        {user.mustChangePassword ? (
          <div className="notice warn" style={{ marginBottom: 12 }}>
            You signed in with a temporary password. Choose your own to continue.
          </div>
        ) : (
          <p className="muted" style={{ marginTop: 0, fontSize: 13 }}>
            Signed in as {user.email}. Changing your password signs out your other sessions.
          </p>
        )}
        <ChangePasswordForm />
        {!user.mustChangePassword && (
          <p style={{ fontSize: 13, marginTop: 14 }}><Link href="/dashboard">← Back to the app</Link></p>
        )}
      </div>
    </div>
  );
}
