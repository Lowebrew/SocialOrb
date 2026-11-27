"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/db/client";
import { verifyPassword } from "@/lib/auth/password";
import { createSession, destroySession } from "@/lib/auth/session";
import { clientIp } from "@/lib/auth/client-ip";
import { isLoginThrottled, recordLoginAttempt } from "@/lib/auth/login-throttle";

export async function loginAction(_prev: unknown, formData: FormData): Promise<{ error?: string }> {
  const email = String(formData.get("email") ?? "").trim().toLowerCase();
  const password = String(formData.get("password") ?? "");
  if (!email || !password) return { error: "Email and password are required." };

  const ip = clientIp(await headers());
  if (await isLoginThrottled(email, ip)) {
    return { error: "Too many failed sign-in attempts. Wait 15 minutes and try again." };
  }

  const user = await prisma.user.findUnique({ where: { email } });
  if (!user || !(await verifyPassword(password, user.passwordHash))) {
    await recordLoginAttempt(email, ip, false);
    await prisma.auditLog.create({ data: { userId: user?.id ?? null, action: "auth.login_failed", detail: email } });
    return { error: "Invalid email or password." };
  }

  await recordLoginAttempt(email, ip, true);
  await createSession(user.id, user.sessionVersion);
  await prisma.auditLog.create({ data: { userId: user.id, action: "auth.login" } });
  redirect(user.mustChangePassword ? "/change-password" : "/dashboard");
}

export async function logoutAction(): Promise<void> {
  await destroySession();
  redirect("/login");
}
