const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { readBackupRecord } = require("../dist/backup-record.js");
const { Store } = require("../dist/store.js");

const csv = require("../examples/backup-v1/sessions/1.json");
const open = require("../examples/backup-v1/sessions/2.json");
const read = record => readBackupRecord(record, record.session.id);

test("the v1 records preserve original wording, the correction link, draft and checkpoint", () => {
  assert.deepEqual(read(structuredClone(csv)), csv);
  assert.deepEqual(read(structuredClone(open)), open);
  assert.throws(() => readBackupRecord(csv, open.session.id), /Session ID/);
});

test("legacy events keep unknown clocks, prior bodies, opaque IDs, 64-bit versions and backward timestamps", () => {
  const record = structuredClone(csv);
  for (const event of record.events) {
    event.sequenceSource = "reconstructed";
    event.utcOffsetMinutes = event.elapsedMs = event.phase = null;
  }
  record.events[1].id = "event:opaque:original";
  record.events[3].payload = {};
  record.events[4].payload.amendment.originalEventId = record.events[1].id;
  record.events[4].occurredAt = "2025-01-01T00:00:00.000Z";
  record.noteVersions[0].id = "9007199254740993";
  assert.equal(read(record).noteVersions[0].id, "9007199254740993");
  delete record.events[4].payload.amendment;
  assert.deepEqual(read(record).events[4].payload, record.events[4].payload);
});

test("invalid note histories, payloads and clocks are rejected even if the member digest matches", () => {
  const cases = [
    [r => { r.notes[0].body = "Other text"; }, /history/],
    [r => { r.notes.reverse(); }, /unordered note/],
    [r => { r.notes[0].updatedAt = null; }, /Incomplete/],
    [r => { r.events[4].payload.amendment.originalEventId = r.events[2].id; }, /correction/],
    [r => { r.events[4].payload.amendment.kind = "late-note"; }, /amendment/],
    [r => { r.events[1].payload.noteId = randomUUID(); }, /reference/],
    [r => { r.attachments[0].noteId = r.notes[1].id; }, /image reference/],
    [r => { r.events[1].payload.imageId = randomUUID(); }, /image reference/],
    [r => { r.noteVersions[0].noteId = randomUUID(); }, /missing note/],
    [r => { r.noteVersions[0].id = "9223372036854775808"; }, /note version/],
    [r => { r.noteVersions[0].id = 3; }, /note version/],
    [r => { r.events[1].payloadVersion = 2; }, /payload version/],
    [r => { r.events[2].kind = "other"; }, /event kind/],
    [r => { r.events[2].id = r.events[1].id; }, /Duplicate event ID/],
    [r => { r.events[2].sequence = 4; }, /sequence/],
    [r => { r.events[2].sessionId = open.session.id; }, /identity/],
    [r => { r.events[1].phase = "paused"; }, /phase/],
    [r => { r.events[1].utcOffsetMinutes = 900; }, /clock/],
    [r => { r.events[1].elapsedMs = -1; }, /clock/],
    [r => { r.events[2].occurredAt = "2026-02-30T00:00:00.000Z"; }, /clock/],
    [r => { r.events[3].payload.unverified = { knownMs: -1, unknownIntervals: 1 }; }, /Finish/],
    [r => { r.events.splice(3); }, /Finish/],
    [r => { r.draft = open.draft; }, /draft/],
    [r => { r.checkpoint = open.checkpoint; }, /checkpoint/],
    [r => { delete r.draft; }, /fields/],
  ];
  for (const [mutate, error] of cases) {
    const record = structuredClone(csv);
    mutate(record);
    assert.throws(() => read(record), error, String(mutate));
  }
});

test("a live break, sleep recovery and late note survive validation without changing the source", t => {
  const db = new Store(":memory:");
  t.after(() => db.close());
  db.start("Clock check");
  const sessionId = db.snapshot("").active.id;
  function capture() {
    let record;
    db.backupSnapshot({ kind: "archive" }, (_path, bytes) => { record = JSON.parse(bytes); });
    return read(record);
  }
  db.startBreak({ sessionId, expectedSequence: 1, minutes: 10 });
  db.saveDraft({ sessionId, expectedRevision: 0, body: "First" });
  db.saveDraft({ sessionId, expectedRevision: 1, body: "" });
  const active = capture();
  assert.deepEqual(active.draft, { revision: 2, body: "" });
  assert.equal(active.checkpoint.phaseSequence, 2);
  active.checkpoint.phaseSequence = 1;
  assert.throws(() => read(active), /wrong phase/);
  db.suspend();
  assert.equal(capture().checkpoint.source, "suspend");
  db.wake();
  const recovered = capture();
  assert.equal(recovered.events[3].payload.interruption.observation, "resume");
  recovered.events[2].payload.startSequence = 1;
  assert.throws(() => read(recovered), /break reference/);
  db.finish(sessionId);
  db.addLateNote({ sessionId, id: randomUUID(), body: "<html> stays text ☕" });
  const finished = capture();
  assert.equal(finished.notes.length, 0);
  assert.equal(finished.events.at(-1).payload.amendment.kind, "late-note");
  assert.deepEqual(finished.events, db.sessionEvents({ sessionId }).events);
});
