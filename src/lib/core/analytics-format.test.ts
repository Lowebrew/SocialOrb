import { test } from "node:test";
import assert from "node:assert/strict";
import { compactNumber, dailySeries, interactions, parseRange, seriesChange, signed, toCsv } from "./analytics-format";

test("ranges default to 30 days", () => {
  assert.equal(parseRange("90"), 90);
  assert.equal(parseRange("45"), 30);
  assert.equal(parseRange(undefined), 30);
});

test("daily series keeps each day's last value, oldest first", () => {
  const s = dailySeries([
    { capturedAt: new Date("2026-11-02T18:00:00Z"), value: 120 },
    { capturedAt: new Date("2026-11-01T06:00:00Z"), value: 100 },
    { capturedAt: new Date("2026-11-01T18:00:00Z"), value: 105 },
    { capturedAt: new Date("2026-11-02T06:00:00Z"), value: 110 },
  ]);
  assert.deepEqual(s, [{ t: "2026-11-01", v: 105 }, { t: "2026-11-02", v: 120 }]);
});

test("series change needs two points", () => {
  assert.equal(seriesChange([{ t: "2026-11-01", v: 5 }]), null);
  assert.deepEqual(seriesChange([{ t: "a", v: 200 }, { t: "b", v: 250 }]), { first: 200, last: 250, delta: 50, pct: 0.25 });
  assert.equal(seriesChange([{ t: "a", v: 0 }, { t: "b", v: 3 }])?.pct, null);
});

test("compact numbers", () => {
  assert.equal(compactNumber(1284), "1,284");
  assert.equal(compactNumber(12_940), "12.9K");
  assert.equal(compactNumber(4_210_000), "4.2M");
  assert.equal(signed(1500), "+1,500");
  assert.equal(signed(-20), "−20");
  assert.equal(signed(0), "0");
});

test("interactions sum likes, replies and reposts but not views", () => {
  assert.equal(interactions({ likes: 3, replies: null, reposts: 2, views: 1000 }), 5);
});

test("CSV escapes quotes/commas/newlines and neutralises formulas", () => {
  const csv = toCsv([
    ["post", "likes"],
    ['He said "hi", then left\nbye', 3],
    ["=HYPERLINK(\"http://evil\")", null],
    ["-1 is fine as a number", -1],
  ]);
  assert.equal(
    csv,
    'post,likes\r\n"He said ""hi"", then left\nbye",3\r\n"\'=HYPERLINK(""http://evil"")",\r\n\'-1 is fine as a number,-1\r\n',
  );
});
