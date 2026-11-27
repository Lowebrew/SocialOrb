// Route protection. Verifies the session-JWT signature at the edge (no DB access here)
// and redirects unauthenticated users to /login. Full user lookup happens server-side
// in the app layout via getSessionUser().

import { NextResponse, type NextRequest } from "next/server";
import { jwtVerify } from "jose";

// Reachable without a session. AUTH_PAGES additionally bounce signed-in users to the app.
const PUBLIC_PATHS = ["/login", "/api/media", "/api/health", "/api/auth/signout"];
const AUTH_PAGES = ["/login"];

async function isValid(token: string | undefined): Promise<boolean> {
  if (!token) return false;
  const s = process.env.SESSION_SECRET;
  if (!s) return false;
  try {
    await jwtVerify(token, new TextEncoder().encode(s));
    return true;
  } catch {
    return false;
  }
}

export async function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;
  const token = req.cookies.get("st_session")?.value;
  const authed = await isValid(token);
  const matches = (p: string) => pathname === p || pathname.startsWith(p + "/");
  const isPublic = PUBLIC_PATHS.some(matches);

  if (!authed && !isPublic) {
    const url = req.nextUrl.clone();
    url.pathname = "/login";
    return NextResponse.redirect(url);
  }
  if (authed && AUTH_PAGES.some(matches)) {
    const url = req.nextUrl.clone();
    url.pathname = "/dashboard";
    return NextResponse.redirect(url);
  }
  return NextResponse.next();
}

export const config = {
  // Run on everything except Next internals and static assets.
  matcher: ["/((?!_next/static|_next/image|favicon.ico|.*\\..*).*)"],
};
