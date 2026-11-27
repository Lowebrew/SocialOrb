import { test } from "node:test";
import assert from "node:assert/strict";
import { isPublishable, postStatusLabel, postStatusTone, rollupPostStatus } from "./post-status";

test("rollupPostStatus: all targets succeed -> published", () => {
  assert.equal(rollupPostStatus(3, 0), "published");
});

test("rollupPostStatus: some fail -> partial (not published)", () => {
  assert.equal(rollupPostStatus(2, 1), "partial");
});

test("rollupPostStatus: none succeed -> failed", () => {
  assert.equal(rollupPostStatus(0, 2), "failed");
});

test("rollupPostStatus: no targets -> failed", () => {
  assert.equal(rollupPostStatus(0, 0), "failed");
});

test("partial and failed posts can be retried; in-flight/pending ones cannot", () => {
  assert.equal(isPublishable("partial"), true);
  assert.equal(isPublishable("failed"), true);
  assert.equal(isPublishable("publishing"), false);
  assert.equal(isPublishable("pending_approval"), false);
  assert.equal(isPublishable("published"), false);
});

test("status presentation", () => {
  assert.equal(postStatusTone("partial"), "warn");
  assert.equal(postStatusTone("unknown-status"), "muted");
  assert.equal(postStatusLabel("pending_approval"), "pending approval");
  assert.equal(postStatusLabel("partial"), "partially published");
});
