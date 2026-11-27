// Integration-test harness: each test file gets a fresh SQLite database built
// from the real migrations, a temp upload dir, and mocks for the two Next.js
// request-scoped modules (cookies -> a signed session for whoever you log in as,
// revalidatePath -> no-op). Import app modules AFTER calling setup(), with
// `await import(...)`, so they see the test database and the mocks.
//
// Run with: npm run test:integration

import { mock } from "node:test";
import { execSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { randomBytes } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { SignJWT } from "jose";

let sessionToken = "";
// Other cookies set by the code under test (e.g. the active workspace).
const cookieJar = new Map<string, string>();

export function setup() {
  const dir = mkdtempSync(path.join(os.tmpdir(), "socialtroll-it-"));
  process.env.DATABASE_URL = `file:${path.join(dir, "test.db").replace(/\\/g, "/")}`;
  process.env.UPLOAD_DIR = path.join(dir, "uploads");
  process.env.SESSION_SECRET ||= "integration-test-session-secret-0123456789";
  process.env.TOKEN_ENCRYPTION_KEY ||= randomBytes(32).toString("base64");
  execSync("npx prisma migrate deploy", { env: process.env, stdio: "pipe" });

  mock.module("next/headers", {
    namedExports: {
      cookies: async () => ({
        get: (name: string) => {
          if (name === "st_session") return sessionToken ? { value: sessionToken } : undefined;
          const value = cookieJar.get(name);
          return value === undefined ? undefined : { value };
        },
        set: (name: string, value: string) => {
          if (name !== "st_session") cookieJar.set(name, value);
        },
        delete: (name: string) => {
          cookieJar.delete(name);
        },
      }),
      headers: async () => new Headers(),
    },
  });
  mock.module("next/cache", { namedExports: { revalidatePath: () => {}, revalidateTag: () => {} } });
  // Next aliases "server-only" away at build time; outside Next it throws on import.
  mock.module("server-only", { namedExports: {} });

  return {
    dir,
    // Call after prisma.$disconnect() — Windows won't delete an open SQLite file.
    cleanup: () => {
      try {
        rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      } catch {
        // a leftover temp dir is harmless
      }
    },
  };
}

// Signs a session cookie for userId. Pass the user's sessionVersion to mimic a
// token issued after a password change (omitted = a token from before any change).
export async function loginAs(userId: string | null, sessionVersion?: number): Promise<void> {
  cookieJar.clear(); // a different person, a fresh browser
  sessionToken = userId
    ? await new SignJWT(sessionVersion === undefined ? { sub: userId } : { sub: userId, sv: sessionVersion })
        .setProtectedHeader({ alg: "HS256" })
        .setIssuedAt()
        .setExpirationTime("1h")
        .sign(new TextEncoder().encode(process.env.SESSION_SECRET))
    : "";
}

export function form(fields: Record<string, string | string[]>): FormData {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) for (const x of [v].flat()) f.append(k, x);
  return f;
}

// A workspace with members of the given roles and stub-network accounts.
export async function seedWorkspace(roles: string[], networks: string[] = ["nextdoor"]) {
  const { prisma } = await import("@/lib/db/client");
  const { encryptCreds } = await import("@/lib/crypto/tokens");
  const ws = await prisma.workspace.create({ data: { name: `ws-${randomBytes(3).toString("hex")}` } });
  const users: Record<string, { id: string }> = {};
  for (const role of roles) {
    const u = await prisma.user.create({
      data: { email: `${role}-${randomBytes(4).toString("hex")}@test.local`, name: role, role, passwordHash: "x" },
    });
    await prisma.workspaceMember.create({ data: { workspaceId: ws.id, userId: u.id, role } });
    users[role] = u;
  }
  const accounts = [];
  for (const network of networks) {
    accounts.push(
      await prisma.socialAccount.create({
        data: {
          workspaceId: ws.id,
          network,
          externalId: `${network}-${randomBytes(3).toString("hex")}`,
          handle: `${network}_handle`,
          displayName: network,
          capabilitiesJson: "{}",
          encryptedCreds: encryptCreds({ stub: "true" }),
        },
      }),
    );
  }
  return { ws, users, accounts };
}

export const inHours = (h: number) => new Date(Date.now() + h * 3600_000).toISOString();
