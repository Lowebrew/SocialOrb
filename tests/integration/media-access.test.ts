// Uploaded images are private: members of the owning workspace (by session) and
// holders of a valid signed, unexpired link can load them; nobody else can.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { loginAs, seedWorkspace, setup } from "./helpers";

const env = setup();

let prisma: typeof import("@/lib/db/client").prisma;
before(async () => {
  ({ prisma } = await import("@/lib/db/client"));
});
after(async () => {
  await prisma.$disconnect();
  env.cleanup();
});

test("image access: members, signed links, and nobody else", async () => {
  const sharp = (await import("sharp")).default;
  const { saveImage, publicMediaUrl } = await import("@/lib/media/store");
  const { signMediaPath } = await import("@/lib/media/signed");
  const { GET } = await import("@/app/api/media/[id]/route");

  const a = await seedWorkspace(["admin", "viewer"]);
  const b = await seedWorkspace(["admin"]);
  const png = await sharp({ create: { width: 32, height: 32, channels: 3, background: "red" } }).png().toBuffer();
  const img = await saveImage(new File([new Uint8Array(png)], "red.png", { type: "image/png" }), {
    workspaceId: a.ws.id,
    userId: a.users.admin.id,
  });

  const get = (pathAndQuery: string) =>
    GET(new Request(`http://localhost${pathAndQuery}`), { params: Promise.resolve({ id: img.id }) });
  const plain = `/api/media/${img.id}`;

  // Anonymous, no signature: as if it didn't exist.
  await loginAs(null);
  assert.equal((await get(plain)).status, 404);

  // Any member of the owning workspace (even a viewer) can load it, privately cached.
  await loginAs(a.users.viewer.id);
  const member = await get(plain);
  assert.equal(member.status, 200);
  assert.equal(member.headers.get("content-type"), "image/jpeg");
  assert.match(member.headers.get("cache-control") ?? "", /^private/);

  // A signed-in member of a different workspace can't.
  await loginAs(b.users.admin.id);
  assert.equal((await get(plain)).status, 404);

  // A valid signed link works without a session (how Instagram fetches it).
  await loginAs(null);
  const signed = await get(signMediaPath(img.id));
  assert.equal(signed.status, 200);
  assert.match(signed.headers.get("cache-control") ?? "", /^public, max-age=\d+$/);

  // Expired, tampered, or signed for a different image: refused.
  assert.equal((await get(signMediaPath(img.id, Date.now() - 2 * 86400_000))).status, 404);
  const good = new URL(`http://x${signMediaPath(img.id)}`);
  const exp = good.searchParams.get("exp")!;
  const sig = good.searchParams.get("sig")!;
  assert.equal((await get(`${plain}?exp=${Number(exp) + 3600}&sig=${sig}`)).status, 404);
  assert.equal((await get(`${plain}?exp=${exp}&sig=${sig.slice(0, -2)}AA`)).status, 404);
  const other = new URL(`http://x${signMediaPath("0".repeat(32))}`);
  assert.equal((await get(`${plain}?${other.searchParams}`)).status, 404);

  // The URL handed to networks is absolute and signed.
  process.env.PUBLIC_BASE_URL = "https://social.example.com/";
  const url = new URL(publicMediaUrl(img.id)!);
  assert.equal(url.origin + url.pathname, `https://social.example.com/api/media/${img.id}`);
  assert.equal((await get(url.pathname + url.search)).status, 200);
  delete process.env.PUBLIC_BASE_URL;
});
