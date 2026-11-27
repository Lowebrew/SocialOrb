import { test } from "node:test";
import assert from "node:assert/strict";
import { truncate } from "./text";

test("short text is unchanged", () => {
  assert.equal(truncate("Hello", 10), "Hello");
  assert.equal(truncate("Autumn 🍁", 8), "Autumn 🍁");
});

test("long text is cut with an ellipsis, never splitting an emoji", () => {
  assert.equal(truncate("Autumn Blend is back 🍁 Maple", 22), "Autumn Blend is back…");
  assert.equal(truncate("Autumn Blend is back 🍁 Maple", 23), "Autumn Blend is back 🍁…");
  const out = truncate("🍁🍁🍁🍁🍁", 3);
  assert.equal(out, "🍁🍁…");
  assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(out), "no lone surrogate");
  // A ZWJ family and a flag count as one character each.
  assert.equal(truncate("👨‍👩‍👧 family and 🇺🇸 flag", 2), "👨‍👩‍👧…");
});
