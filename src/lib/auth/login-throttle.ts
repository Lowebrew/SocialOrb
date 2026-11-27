// Brute-force protection for password login. Failed attempts are recorded per
// email and per client IP; once either crosses its limit inside the window,
// further attempts are refused until the window slides past them. A successful
// login resets the per-email count. Stored in the DB so it holds across
// multiple web instances and restarts.

import "server-only";

import { prisma } from "@/lib/db/client";

export const LOGIN_WINDOW_MS = 15 * 60 * 1000;
export const MAX_FAILURES_PER_EMAIL = 5;
export const MAX_FAILURES_PER_IP = 20;

// Best-effort client IP. Only trustworthy behind a proxy that overwrites
// X-Forwarded-For; the per-email limit does not depend on it.
export function clientIp(headers: Headers): string {
  const forwarded = headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || headers.get("x-real-ip")?.trim() || "";
}

export async function isLoginThrottled(email: string, ip: string, now = new Date()): Promise<boolean> {
  const windowStart = new Date(now.getTime() - LOGIN_WINDOW_MS);

  const lastSuccess = await prisma.loginAttempt.findFirst({
    where: { email, success: true, createdAt: { gte: windowStart } },
    orderBy: { createdAt: "desc" },
    select: { createdAt: true },
  });
  const emailSince = lastSuccess?.createdAt ?? windowStart;

  const [emailFailures, ipFailures] = await Promise.all([
    prisma.loginAttempt.count({ where: { email, success: false, createdAt: { gt: emailSince } } }),
    ip
      ? prisma.loginAttempt.count({ where: { ip, success: false, createdAt: { gte: windowStart } } })
      : Promise.resolve(0),
  ]);

  return emailFailures >= MAX_FAILURES_PER_EMAIL || ipFailures >= MAX_FAILURES_PER_IP;
}

export async function recordLoginAttempt(email: string, ip: string, success: boolean): Promise<void> {
  await prisma.loginAttempt.create({ data: { email, ip, success } });
  // Opportunistic cleanup so the table doesn't grow without bound.
  if (Math.random() < 0.02) {
    await prisma.loginAttempt
      .deleteMany({ where: { createdAt: { lt: new Date(Date.now() - 24 * 60 * 60 * 1000) } } })
      .catch(() => {});
  }
}
