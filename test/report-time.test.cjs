const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { formatRecordedTimestamp, formatDisplayedTimestamp, formatSessionEventTime } = require("../dist/report-time.mjs");

function event(occurredAt, utcOffsetMinutes, elapsedMs) {
  return { occurredAt, utcOffsetMinutes, elapsedMs };
}

test("formats zero elapsed time without treating it as missing", () => {
  assert.match(formatSessionEventTime(event("2026-12-04T10:15:00.000Z", 0, 0)), /elapsed 0 ms$/);
});

test("labels missing elapsed time as unknown", () => {
  assert.match(formatSessionEventTime(event("2026-12-04T10:15:00.000Z", 0, null)), /elapsed unknown$/);
});

test("applies a captured half-hour offset across midnight", () => {
  assert.equal(formatRecordedTimestamp("2026-12-04T20:45:00.000Z", 330),
    "UTC 2026-12-04T20:45:00.000Z · recorded 2026-12-05T02:15:00.000 UTC+05:30");
});

test("reports a missing captured offset instead of using the host zone", () => {
  assert.equal(formatRecordedTimestamp("2026-12-04T20:45:00.000Z", null),
    "UTC 2026-12-04T20:45:00.000Z · recorded offset unknown");
});

test("formats the same event identically under different host time zones", () => {
  const script = 'const { formatSessionEventTime } = require("./dist/report-time.mjs"); console.log(formatSessionEventTime({ occurredAt: "2026-12-04T20:45:00.000Z", utcOffsetMinutes: 330, elapsedMs: 0 }));';
  const outputs = ["UTC", "America/Los_Angeles", "Asia/Kolkata"].map(TZ => {
    const result = spawnSync(process.execPath, ["-e", script], { cwd: process.cwd(), env: { ...process.env, TZ }, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  });
  assert.equal(new Set(outputs).size, 1);
});

test("switches a captured event between recorded, UTC, and local display modes", () => {
  const occurredAt = "2026-12-04T20:45:00.000Z";
  const capturedOffset = 330; // The event was recorded in UTC+05:30.
  const localOffset = -300; // Simulate a reader in UTC-05:00.

  assert.equal(
    formatDisplayedTimestamp(occurredAt, capturedOffset, "recorded", localOffset),
    "UTC 2026-12-04T20:45:00.000Z · recorded 2026-12-05T02:15:00.000 UTC+05:30",
  );
  assert.equal(
    formatDisplayedTimestamp(occurredAt, capturedOffset, "utc", localOffset),
    "UTC 2026-12-04T20:45:00.000Z",
  );
  assert.equal(
    formatDisplayedTimestamp(occurredAt, capturedOffset, "local", localOffset),
    "Local 2026-12-04T15:45:00.000 UTC−05:00",
  );
});
