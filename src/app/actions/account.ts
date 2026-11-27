"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/db/client";
import { createSession, getSessionUser } from "@/lib/auth/session";
import { hashPassword, verifyPassword } from "@/lib/auth/password";
import { clientIp } from "@/lib/auth/client-ip";
import { isLoginThrottled, recordLoginAttempt } from "@/lib/auth/login-throttle";
import { isEmailConfigured, sendEmail } from "@/lib/notify/mailer";
import type { ActionResult } from "@/lib/shared/types";

const MIN_PASSWORD_LENGTH = 10;

// Change your own password. Signs out every other session (sessionVersion bump)
// and re-issues this browser's session so you stay signed in here.
export async function changePasswordAction(_prev: ActionResult, formData: FormData): Promise<ActionResult> {
  const user = await getSessionUser();
  if (!user) return { error: "Not authenticated." };

  const current = String(formData.get("current") ?? "");
  const next = String(formData.get("next") ?? "");
  const confirm = String(formData.get("confirm") ?? "");
  if (!current || !next) return { error: "Enter your current and new password." };
  if (next.length < MIN_PASSWORD_LENGTH) return { error: `Use at least ${MIN_PASSWORD_LENGTH} characters.` };
  if (next !== confirm) return { error: "The new passwords don't match." };
  if (next === current) return { error: "The new password must be different from the current one." };
  if (next.toLowerCase() === user.email.toLowerCase()) return { error: "Don't use your email address as your password." };

  // Guessing the current password is throttled like sign-in.
  const ip = clientIp(await headers());
  if (await isLoginThrottled(user.email, ip)) return { error: "Too many failed attempts. Wait 15 minutes and try again." };
  const row = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
  if (!(await verifyPassword(current, row.passwordHash))) {
    await recordLoginAttempt(user.email, ip, false);
    return { error: "Your current password is incorrect." };
  }

  const updated = await prisma.user.update({
    where: { id: user.id },
    data: { passwordHash: await hashPassword(next), mustChangePassword: false, sessionVersion: { increment: 1 } },
  });
  await createSession(user.id, updated.sessionVersion);
  await prisma.auditLog.create({ data: { userId: user.id, action: "auth.password_change" } });

  if (row.mustChangePassword) redirect("/dashboard");
  return { ok: "Password changed. Any other signed-in sessions were signed out." };
}

// Email notification preferences (Settings page). Unchecked boxes aren't submitted.
export async function updateNotificationPrefsAction(_prev: ActionResult, formData: FormData): Promise<ActionResult> {
  const user = await getSessionUser();
  if (!user) return { error: "Not authenticated." };
  await prisma.user.update({
    where: { id: user.id },
    data: {
      emailOnAssign: formData.get("emailOnAssign") === "on",
      emailOnApproval: formData.get("emailOnApproval") === "on",
      emailOnPostResult: formData.get("emailOnPostResult") === "on",
    },
  });
  return { ok: "Saved." };
}

// Send a test email to yourself right away (not queued), so SMTP problems show here.
export async function sendTestEmailAction(_prev: ActionResult, _formData: FormData): Promise<ActionResult> {
  const user = await getSessionUser();
  if (!user) return { error: "Not authenticated." };
  if (!isEmailConfigured()) return { error: "Email isn't set up on this server (SMTP_HOST is empty)." };
  try {
    await sendEmail({
      to: user.email,
      subject: "SocialTroll test email",
      text: `Hi ${user.name},\n\nEmail notifications from SocialTroll are working.`,
    });
    return { ok: `Sent to ${user.email}. Check your inbox (and spam folder).` };
  } catch (err) {
    return { error: `Sending failed: ${err instanceof Error ? err.message : String(err)}` };
  }
}
