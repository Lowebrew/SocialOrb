import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth/session";
import { Sidebar } from "./_components/Sidebar";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await getSessionUser();
  if (!user) redirect("/login");

  return (
    <div className="app">
      <Sidebar user={{ name: user.name, email: user.email, role: user.role }} />
      <main className="content">{children}</main>
    </div>
  );
}
