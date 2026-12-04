const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { mkdtempSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { StatementSync } = require("node:sqlite");
const sharp = require("sharp");
const { prepareImage } = require("../dist/note-image.js");
const { Store } = require("../dist/store.js");

function start(store, title) {
  store.start(title);
  return store.snapshot("").active.id;
}

function edit(store, noteId, body, reason) {
  store.editNote({ id: noteId, expectedUpdatedAt: store.note(noteId).updatedAt, body, reason });
}

test("a report isolates the selected recording, original captions and separately dated amendments", async t => {
  const monday = Date.parse("2026-06-15T12:00:00Z");
  t.mock.timers.enable({ apis: ["Date"], now: monday });
  t.mock.method(Date.prototype, "getTimezoneOffset", () => 240);
  let now = 0;
  const store = new Store(":memory:", () => now);
  t.after(() => store.close());
  const sessionId = start(store, "CSV review");
  const noteId = randomUUID();
  const png = await sharp({ create: { width: 3, height: 2, channels: 3, background: "yellow" } }).png().toBuffer();
  const image = await prepareImage(png);
  now = 2000;
  store.addNote({ sessionId, id: noteId, body: "Two blank rows", imageId: image.id }, image);
  edit(store, noteId, "Keep both orders");
  now = 3000;
  t.mock.timers.setTime(monday + now);
  store.finish(sessionId);

  // Identical title, image bytes and capture day in another recording.
  const other = start(store, "CSV review");
  const otherImage = await prepareImage(png);
  store.addNote({ sessionId: other, id: randomUUID(), body: "Other session", imageId: otherImage.id }, otherImage);
  store.finish(other);
  store.addLateNote({ sessionId: other, id: randomUUID(), body: "Unrelated follow-up" });

  const times = [monday + 86400000, monday - 1000, monday + 86400001];
  t.mock.timers.setTime(times[0]);
  edit(store, noteId, "Delivery dates were blank", "Checked the sheet");
  t.mock.timers.setTime(times[1]);
  edit(store, noteId, "Ship-by dates were blank", "Checked the header");
  t.mock.timers.setTime(times[2]);
  const lateId = randomUUID();
  store.addLateNote({ sessionId, id: lateId, body: "Handed off the CSV" });

  const report = store.reportSnapshot(sessionId);
  assert.deepEqual({ ...report.session }, { id: sessionId, title: "CSV review",
    startedAt: new Date(monday).toISOString(), finishedAt: new Date(monday + 3000).toISOString() });
  const log = store.sessionEvents({ sessionId }).events;
  assert.deepEqual(report.originalEvents, log.slice(0, 4));
  assert.deepEqual(report.originalEvents.slice(1, 3).map(e => e.payload.body), ["Two blank rows", "Keep both orders"]);
  assert.equal(report.originalEvents[1].payload.imageId, image.id);
  assert.deepEqual(report.amendments, log.slice(4));
  assert.deepEqual(report.amendments.map(e => [e.id, e.payload.body, e.payload.amendment]), [
    [log[4].id, "Delivery dates were blank", { kind: "correction", originalEventId: noteId, reason: "Checked the sheet" }],
    [log[5].id, "Ship-by dates were blank", { kind: "correction", originalEventId: noteId, reason: "Checked the header" }],
    [lateId, "Handed off the CSV", { kind: "late-note" }],
  ]);
  assert.deepEqual(report.amendments.map(e => [e.occurredAt, e.utcOffsetMinutes, e.elapsedMs]),
    times.map(time => [new Date(time).toISOString(), -240, null]));
  assert.deepEqual(report.timing, { focusMs: 3000, pausedMs: 0, breakMs: 0, elapsedMs: 3000, unverified: null });
  assert.deepEqual(report.attachments.map(a => ({ ...a })), [{ id: image.id, noteId, mime: "image/png",
    width: 3, height: 2, sha256: image.sha256, byteLength: image.bytes.length }]);
  assert.deepEqual(report.counts, { originalEvents: 4, originalNotes: 1, amendments: 3, attachments: 1 });
});

test("a writer can commit a correction during a report read and only the next snapshot sees it", t => {
  const dir = mkdtempSync(join(tmpdir(), "st-report-"));
  const path = join(dir, "archive.sqlite");
  const reader = new Store(path);
  const writer = new Store(path);
  t.after(() => { writer.close(); reader.close(); rmSync(dir, { recursive: true, force: true }); });
  const sessionId = start(writer, "Handoff");
  const id = randomUUID();
  writer.addNote({ sessionId, id, body: "Original" });
  writer.finish(sessionId);
  const before = reader.reportSnapshot(sessionId);
  const get = StatementSync.prototype.get;
  let committed = false;
  // The header SELECT establishes the reader's snapshot before the separate WAL writer commits.
  const interleave = t.mock.method(StatementSync.prototype, "get", function (...args) {
    const row = get.apply(this, args);
    if (!committed && row?.id === sessionId && row.finishedAt) {
      committed = true;
      edit(writer, id, "Corrected");
    }
    return row;
  });
  try { assert.deepEqual(reader.reportSnapshot(sessionId), before); }
  finally { interleave.mock.restore(); }
  assert.ok(committed);
  const after = reader.reportSnapshot(sessionId);
  assert.deepEqual(after.originalEvents, before.originalEvents);
  assert.deepEqual(after.amendments.map(e => e.payload.body), ["Corrected"]);
  assert.equal(after.counts.amendments, 1);
});

test("a report carries known and unknown gaps separately from measured phase totals", t => {
  const epoch = Date.parse("2026-06-15T09:00:00Z");
  t.mock.timers.enable({ apis: ["Date"], now: epoch });
  let now = 0;
  const store = new Store(":memory:", () => now);
  t.after(() => store.close());
  const sessionId = start(store, "Interrupted review");
  now = 1000;
  t.mock.timers.setTime(epoch + now);
  store.startBreak({ sessionId, expectedSequence: 1, minutes: 10 });
  now = 3000;
  t.mock.timers.setTime(epoch + now);
  store.suspend();
  t.mock.timers.setTime(epoch + 13000);
  store.wake();
  now = 5000;
  t.mock.timers.setTime(epoch + 15000);
  store.suspend();
  t.mock.timers.setTime(epoch);
  store.wake();
  now = 6000;
  store.finish(sessionId);
  const report = store.reportSnapshot(sessionId);
  assert.deepEqual(report.timing, { focusMs: 1000, breakMs: 2000, pausedMs: 3000,
    elapsedMs: null, unverified: { knownMs: 10000, unknownIntervals: 1 } });
  assert.deepEqual(report.originalEvents.filter(e => e.payload.interruption).map(e => e.payload.interruption.unverifiedMs),
    [10000, null]);
});

test("reports reject unavailable sessions and include original events beyond the replay page size", t => {
  const store = new Store(":memory:");
  t.after(() => store.close());
  assert.throws(() => store.reportSnapshot("bad id"), /invalid ID/);
  assert.throws(() => store.reportSnapshot(randomUUID()), /finished session/);
  const sessionId = start(store, "Long recording");
  assert.throws(() => store.reportSnapshot(sessionId), /finished session/);
  for (let i = 0; i < 105; i++) store.addNote({ sessionId, id: randomUUID(), body: "Note " + i });
  store.finish(sessionId);
  const report = store.reportSnapshot(sessionId);
  assert.deepEqual(report.counts, { originalEvents: 107, originalNotes: 105, amendments: 0, attachments: 0 });
  assert.deepEqual(report.originalEvents.map(e => e.sequence), Array.from({ length: 107 }, (_, i) => i + 1));
  assert.equal(report.originalEvents.at(-2).payload.body, "Note 104");
  assert.equal(report.originalEvents.at(-1).kind, "session.finished");
});
