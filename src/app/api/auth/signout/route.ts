// Clears the session cookie and goes to /login. Used when a cookie is still
// validly signed but no longer valid (user deleted, password changed elsewhere):
// the edge middleware only checks the signature, so without clearing it the
// browser would bounce between /login and the app.

import { NextResponse } from "next/server";
import { SESSION_COOKIE } from "@/lib/auth/session";

export async function GET(req: Request) {
  const res = NextResponse.redirect(new URL("/login", req.url));
  res.cookies.delete(SESSION_COOKIE);
  return res;
}
