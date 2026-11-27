import { test } from "node:test";
import assert from "node:assert/strict";
import { assertCan, can, roleAtLeast } from "./permissions";

test("viewer is read-only", () => {
  assert.equal(can("viewer", "view"), true);
  assert.equal(can("viewer", "compose"), false);
  assert.equal(can("viewer", "reply"), false);
});

test("roles inherit lower privileges", () => {
  assert.equal(can("editor", "compose"), true);
  assert.equal(can("editor", "approve"), false);
  assert.equal(can("approver", "approve"), true);
  assert.equal(can("approver", "manage_accounts"), false);
  assert.equal(can("admin", "manage_users"), true);
});

test("unknown roles fall back to viewer", () => {
  assert.equal(can("superuser", "compose"), false);
  assert.equal(can("", "view"), true);
  assert.equal(roleAtLeast("bogus", "editor"), false);
});

test("assertCan throws for insufficient role", () => {
  assert.throws(() => assertCan("editor", "manage_accounts"), /not permitted/);
  assert.doesNotThrow(() => assertCan("admin", "manage_accounts"));
});
