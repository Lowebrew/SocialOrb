import { test } from "node:test";
import assert from "node:assert/strict";
import { formatDateTime, monthKey, parseScheduledAt, safeTimeZone, zonedParts } from "./time";

test("a post at 02:00 UTC belongs to the previous day in New York", () => {
  const instant = new Date("2026-12-01T02:00:00Z");
  assert.deepEqual(zonedParts(instant, "UTC"), { year: 2026, month: 12, day: 1 });
  assert.deepEqual(zonedParts(instant, "America/New_York"), { year: 2026, month: 11, day: 30 });
  assert.deepEqual(zonedParts(instant, "Asia/Tokyo"), { year: 2026, month: 12, day: 1 });
});

test("formatting uses the viewer's zone, not the server's", () => {
  const instant = new Date("2026-11-27T14:00:00Z");
  assert.match(formatDateTime(instant, "America/New_York"), /9:00\sAM/);
  assert.match(formatDateTime(instant, "Europe/Berlin"), /3:00\sPM/);
});

test("scheduled times must carry an explicit offset", () => {
  assert.equal(parseScheduledAt("2026-11-27T09:00"), null, "bare wall-clock time is ambiguous");
  assert.equal(parseScheduledAt("garbage Z"), null);
  assert.equal(parseScheduledAt("2026-11-27T14:00:00.000Z")?.toISOString(), "2026-11-27T14:00:00.000Z");
  assert.equal(parseScheduledAt("2026-11-27T09:00:00-05:00")?.toISOString(), "2026-11-27T14:00:00.000Z");
});

test("invalid timezones fall back to UTC", () => {
  assert.equal(safeTimeZone("Not/AZone"), "UTC");
  assert.equal(safeTimeZone(undefined), "UTC");
  assert.equal(safeTimeZone("America/Chicago"), "America/Chicago");
});

test("monthKey rolls years over", () => {
  assert.equal(monthKey(2026, 0), "2025-12");
  assert.equal(monthKey(2026, 13), "2027-01");
  assert.equal(monthKey(2026, 11), "2026-11");
});
