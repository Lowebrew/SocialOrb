import { before, test } from "node:test";
import assert from "node:assert/strict";
import { SignJWT } from "jose";
import { createOAuthState, verifyOAuthState } from "./oauth-state";

const alice = { userId: "user_alice", workspaceId: "ws_a" };

before(() => {
  process.env.SESSION_SECRET = "test-secret-that-is-long-enough-for-hs256";
});

test("accepts the same user, workspace, provider and nonce", async () => {
  const { state, cookie } = await createOAuthState("reddit", alice);
  assert.equal(await verifyOAuthState("reddit", cookie, state, alice), true);
});

test("rejects a different signed-in user", async () => {
  const { state, cookie } = await createOAuthState("reddit", alice);
  assert.equal(await verifyOAuthState("reddit", cookie, state, { ...alice, userId: "user_bob" }), false);
});

test("rejects a different workspace", async () => {
  const { state, cookie } = await createOAuthState("reddit", alice);
  assert.equal(await verifyOAuthState("reddit", cookie, state, { ...alice, workspaceId: "ws_b" }), false);
});

test("rejects a state cookie from another provider", async () => {
  const { state, cookie } = await createOAuthState("meta", alice);
  assert.equal(await verifyOAuthState("x", cookie, state, alice), false);
});

test("rejects a mismatched or missing state parameter", async () => {
  const { cookie } = await createOAuthState("x", alice);
  assert.equal(await verifyOAuthState("x", cookie, "not-the-nonce", alice), false);
  assert.equal(await verifyOAuthState("x", cookie, null, alice), false);
  assert.equal(await verifyOAuthState("x", undefined, "anything", alice), false);
});

test("rejects a tampered or foreign-signed cookie", async () => {
  const { state, cookie } = await createOAuthState("x", alice);
  assert.equal(await verifyOAuthState("x", cookie.slice(0, -2) + "xx", state, alice), false);

  const forged = await new SignJWT({ nonce: state, prv: "x", ws: alice.workspaceId })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(alice.userId)
    .setExpirationTime("10m")
    .sign(new TextEncoder().encode("some-other-secret-value-entirely"));
  assert.equal(await verifyOAuthState("x", forged, state, alice), false);
});

test("rejects an expired cookie", async () => {
  const state = "abc123";
  const expired = await new SignJWT({ nonce: state, prv: "x", ws: alice.workspaceId })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(alice.userId)
    .setIssuedAt(Math.floor(Date.now() / 1000) - 1200)
    .setExpirationTime(Math.floor(Date.now() / 1000) - 600)
    .sign(new TextEncoder().encode(process.env.SESSION_SECRET));
  assert.equal(await verifyOAuthState("x", expired, state, alice), false);
});
