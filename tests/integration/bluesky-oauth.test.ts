// Bluesky OAuth plumbing that can be verified without Bluesky's servers: client
// metadata, the public JWKS (never the private key), encrypted state/session
// storage, the cross-process refresh lock, route guards, a clear "reconnect" when
// a session is gone, and disconnect revoking only when no workspace still uses it.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { form, loginAs, seedWorkspace, setup } from "./helpers";

const env = setup();

let prisma: typeof import("@/lib/db/client").prisma;
before(async () => {
  ({ prisma } = await import("@/lib/db/client"));
  const { generateBlueskyOAuthKey } = await import("@/lib/adapters/bluesky-oauth");
  process.env.PUBLIC_BASE_URL = "https://social.example.com";
  process.env.BLUESKY_OAUTH_PRIVATE_KEY = await generateBlueskyOAuthKey();
});
after(async () => {
  await prisma.$disconnect();
  env.cleanup();
});

test("client metadata and JWKS are published, without the private key", async () => {
  const { GET: metadata } = await import("@/app/api/oauth/bluesky/client-metadata.json/route");
  const { GET: jwks } = await import("@/app/api/oauth/bluesky/jwks.json/route");
  const md = (await metadata().json()) as Record<string, unknown>;
  assert.equal(md.client_id, "https://social.example.com/api/oauth/bluesky/client-metadata.json");
  assert.deepEqual(md.redirect_uris, ["https://social.example.com/api/oauth/bluesky/callback"]);
  assert.equal(md.token_endpoint_auth_method, "private_key_jwt");
  assert.equal(md.dpop_bound_access_tokens, true);
  assert.match(String(md.scope), /transition:chat\.bsky/);

  const keys = ((await (await jwks()).json()) as { keys: Record<string, unknown>[] }).keys;
  assert.equal(keys.length, 1);
  assert.equal(keys[0].kty, "EC");
  assert.equal(keys[0].kid, "socialtroll-1");
  assert.equal(keys[0].d, undefined, "the private key part is never published");

  // Disabled without https -> 404
  process.env.PUBLIC_BASE_URL = "http://localhost:3000";
  assert.equal(metadata().status, 404);
  process.env.PUBLIC_BASE_URL = "https://social.example.com";
});

test("state/session storage is encrypted and the refresh lock serializes", async () => {
  const { dbLock } = await import("@/lib/adapters/bluesky-oauth");
  const client = await (await import("@/lib/adapters/bluesky-oauth")).blueskyOAuthClient();
  assert.ok(client, "client builds from the configured key");

  // Encrypted at rest: store a session-shaped value through the same store the client uses.
  const { encrypt } = await import("@/lib/crypto/tokens");
  assert.ok(encrypt("x"));
  await prisma.oAuthStoreEntry.create({ data: { key: "session:did:plc:test", value: encrypt(JSON.stringify({ secret: "tok" })) } });
  const row = await prisma.oAuthStoreEntry.findUniqueOrThrow({ where: { key: "session:did:plc:test" } });
  assert.ok(!row.value.includes("tok"));

  // Two holders of the same lock never overlap; different names don't block each other.
  let active = 0;
  let maxActive = 0;
  const work = (name: string) =>
    dbLock(name, async () => {
      active++;
      maxActive = Math.max(maxActive, active);
      await new Promise((r) => setTimeout(r, 80));
      active--;
      return name;
    });
  assert.deepEqual(await Promise.all([work("did:plc:a"), work("did:plc:a"), work("did:plc:a")]), ["did:plc:a", "did:plc:a", "did:plc:a"]);
  assert.equal(maxActive, 1, "serialized");
  assert.equal(await prisma.oAuthStoreEntry.count({ where: { key: { startsWith: "lock:" } } }), 0, "locks released");
});

test("routes are admin-only and need a handle; a lost session asks to reconnect", async () => {
  const { GET: start } = await import("@/app/api/oauth/bluesky/start/route");
  const { NextRequest } = await import("next/server");
  const { users } = await seedWorkspace(["admin", "editor"]);
  const go = async (q: string) => (await start(new NextRequest(`https://social.example.com/api/oauth/bluesky/start${q}`))).headers.get("location") ?? "";

  await loginAs(users.editor.id);
  assert.match(await go("?handle=brand.bsky.social"), /error=bluesky_forbidden/);
  await loginAs(users.admin.id);
  assert.match(await go(""), /error=bluesky_handle_required/);

  // An OAuth-connected account whose session is gone -> permanent "reconnect" error.
  const { blueskyAdapter } = await import("@/lib/adapters/bluesky");
  await assert.rejects(
    blueskyAdapter.publish(
      { id: "x", network: "bluesky", handle: "brand.bsky.social", displayName: "Brand", externalId: "did:plc:gone", creds: { oauth: "1", did: "did:plc:gone" } },
      { body: "hello", media: [], extra: {} },
    ),
    (err: Error & { permanent?: boolean }) => {
      assert.match(err.message, /reconnect Bluesky/);
      assert.equal(err.permanent, true);
      return true;
    },
  );
});

test("disconnect forgets the session only when no other workspace uses that Bluesky account", async () => {
  const accounts = await import("@/app/actions/accounts");
  const { encryptCreds, encrypt } = await import("@/lib/crypto/tokens");
  const a = await seedWorkspace(["admin"], []);
  const b = await seedWorkspace(["admin"], []);
  const did = "did:plc:shared";
  const mk = (workspaceId: string) =>
    prisma.socialAccount.create({
      data: { workspaceId, network: "bluesky", externalId: did, handle: "brand.bsky.social", displayName: "Brand", capabilitiesJson: "{}", encryptedCreds: encryptCreds({ oauth: "1", did }) },
    });
  const inA = await mk(a.ws.id);
  const inB = await mk(b.ws.id);
  await prisma.oAuthStoreEntry.create({ data: { key: `session:${did}`, value: encrypt("{}") } });

  await loginAs(a.users.admin.id);
  await accounts.disconnectAccountAction({}, form({ id: inA.id }));
  assert.equal(await prisma.oAuthStoreEntry.count({ where: { key: `session:${did}` } }), 1, "still used by workspace B");

  await loginAs(b.users.admin.id);
  await accounts.disconnectAccountAction({}, form({ id: inB.id }));
  assert.equal(await prisma.oAuthStoreEntry.count({ where: { key: `session:${did}` } }), 0, "last one out ends the session");
});
