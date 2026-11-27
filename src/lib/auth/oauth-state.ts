// OAuth `state` that is bound to the user + workspace that started the flow.
// The start route puts a random nonce in the provider's `state` parameter and a
// signed (HS256, SESSION_SECRET) short-lived token in an httpOnly cookie. The
// callback accepts only when the nonce matches AND the token was issued to the
// same signed-in user for the same workspace and provider, so a callback URL or
// cookie replayed in another session cannot link an account to the wrong place.

import crypto from "node:crypto";
import { SignJWT, jwtVerify } from "jose";

export const OAUTH_STATE_MAX_AGE = 600; // seconds

export interface OAuthBinding {
  userId: string;
  workspaceId: string;
}

export function oauthStateCookieName(provider: string): string {
  return `${provider}_oauth_state`;
}

function secret(): Uint8Array {
  const s = process.env.SESSION_SECRET;
  if (!s) throw new Error("SESSION_SECRET is not set.");
  return new TextEncoder().encode(s);
}

export async function createOAuthState(
  provider: string,
  binding: OAuthBinding,
): Promise<{ state: string; cookie: string }> {
  const state = crypto.randomBytes(16).toString("hex");
  const cookie = await new SignJWT({ nonce: state, prv: provider, ws: binding.workspaceId })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(binding.userId)
    .setIssuedAt()
    .setExpirationTime(`${OAUTH_STATE_MAX_AGE}s`)
    .sign(secret());
  return { state, cookie };
}

export async function verifyOAuthState(
  provider: string,
  cookie: string | undefined,
  state: string | null,
  binding: OAuthBinding,
): Promise<boolean> {
  if (!cookie || !state) return false;
  try {
    const { payload } = await jwtVerify(cookie, secret(), { algorithms: ["HS256"] });
    return (
      payload.nonce === state &&
      payload.prv === provider &&
      payload.sub === binding.userId &&
      payload.ws === binding.workspaceId
    );
  } catch {
    return false;
  }
}

export function oauthCookieOptions() {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: OAUTH_STATE_MAX_AGE,
  };
}
