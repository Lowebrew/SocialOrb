// Minimal session layer: an httpOnly, signed-JWT cookie. Invite-only — sessions are
// only ever created by a successful login against a seeded/admin-created user.
// Tokens carry the user's sessionVersion (`sv`); bumping it on a password change or
// reset revokes every outstanding session.
// (A production build would move this to Auth.js; the surface here is deliberately small.)

import "server-only";
import { cookies } from "next/headers";
import { SignJWT, jwtVerify } from "jose";
import { prisma } from "@/lib/db/client";

const COOKIE = "so_session";
const MAX_AGE = 60 * 60 * 24 * 7; // 7 days

function secret(): Uint8Array {
  const s = process.env.SESSION_SECRET;
  if (!s) throw new Error("SESSION_SECRET is not set.");
  return new TextEncoder().encode(s);
}

export const SESSION_COOKIE = COOKIE;

export interface SessionUser {
  id: string;
  email: string;
  name: string;
  role: string;
  mustChangePassword: boolean;
}

export async function createSession(userId: string, sessionVersion: number): Promise<void> {
  const token = await new SignJWT({ sub: userId, sv: sessionVersion })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(`${MAX_AGE}s`)
    .sign(secret());

  const store = await cookies();
  store.set(COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: MAX_AGE,
  });
}

export async function destroySession(): Promise<void> {
  const store = await cookies();
  store.delete(COOKIE);
}

export async function getSessionUser(): Promise<SessionUser | null> {
  const store = await cookies();
  const token = store.get(COOKIE)?.value;
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, secret());
    const userId = payload.sub;
    if (!userId) return null;
    const user = await prisma.user.findUnique({ where: { id: userId } });
    if (!user) return null;
    // Revoked: the password was changed/reset after this token was issued.
    if ((typeof payload.sv === "number" ? payload.sv : 0) !== user.sessionVersion) return null;
    return { id: user.id, email: user.email, name: user.name, role: user.role, mustChangePassword: user.mustChangePassword };
  } catch {
    return null;
  }
}
