// Seed script: creates the default workspace and an invite-only admin user.
// Run with: npm run seed  (after `npm run db:push`)

import { PrismaClient } from "@prisma/client";
import { hashPassword } from "../src/lib/auth/password";

const prisma = new PrismaClient();

async function main() {
  const email = (process.env.SEED_ADMIN_EMAIL ?? "admin@socialtroll.local").toLowerCase();
  const password = process.env.SEED_ADMIN_PASSWORD ?? "changeme123";

  const workspace =
    (await prisma.workspace.findFirst()) ??
    (await prisma.workspace.create({ data: { name: "Default Workspace" } }));

  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) {
    console.log(`Admin user already exists: ${email}`);
  } else {
    const user = await prisma.user.create({
      // The seed password is well known — force a change at first sign-in.
      data: { email, name: "Admin", role: "admin", passwordHash: await hashPassword(password), mustChangePassword: true },
    });
    await prisma.workspaceMember.create({
      data: { workspaceId: workspace.id, userId: user.id, role: "admin" },
    });
    console.log("Seeded admin user:");
    console.log(`  email:    ${email}`);
    console.log(`  password: ${password}  (you'll be asked to change it at first sign-in)`);
  }

  console.log(`Workspace ready: ${workspace.name} (${workspace.id})`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
