const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { mkdtempSync, rmSync } = require("node:fs");
const { join } = require("node:path");
const { tmpdir } = require("node:os");
const { DatabaseSync } = require("node:sqlite");
const { Store } = require("../dist/store.js");
const { buildTimeline } = require("../dist/timeline.mjs");

function changes(db, filters) {
  return db.snapshot({ view: "amendments", search: "", page: 1, pageSize: 10, ...filters });
}

function start(db, title) {
  db.start(title);
  return db.snapshot("").active.id;
}

test("two next-day corrections and a late note retain their capture times, links and original replay across restart", t => {
  const directory = mkdtempSync(join(tmpdir(), "st-amendments-"));
  const file = join(directory, "archive.sqlite");
  let db = new Store(file);
  t.after(() => { db.close(); rmSync(directory, { recursive: true, force: true }); });
  const monday = "2026-11-30T18:00:00.000Z";
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(monday) });
  t.mock.method(Date.prototype, "getTimezoneOffset", () => 300);
  const sessionId = start(db, "CSV review");
  const id = randomUUID();
  db.addNote({ sessionId, id, body: "Two blank records" });
  db.finish(sessionId);
  const original = buildTimeline(db.sessionEvents({ sessionId }).events).markers;
  // Tuesday just before midnight in the captured offset, already Wednesday in UTC.
  const times = ["2026-12-02T04:59:00.000Z", "2026-12-02T04:59:10.000Z", "2026-12-02T04:59:20.000Z"];
  const bodies = ["Two blank dates", "Two blank delivery dates", "Kept both orders"];
  const other = start(db, "Unrelated");
  [0, 1].forEach(i => {
    t.mock.timers.setTime(Date.parse(times[i]));
    const input = { sessionId, id, expectedUpdatedAt: db.note(id).updatedAt, body: bodies[i], reason: "Checked source " + i };
    db.editNote(input);
    db.editNote(input);
  });
  t.mock.timers.setTime(Date.parse(times[2]));
  const late = { id: randomUUID(), sessionId, body: bodies[2] };
  db.addLateNote(late);
  db.addLateNote(late);
  db.close();
  db = new Store(file);

  const replay = buildTimeline(db.sessionEvents({ sessionId }).events);
  assert.deepEqual(replay.markers, original);
  assert.deepEqual(replay.later.map(e => [e.occurredAt, e.utcOffsetMinutes, e.phase, e.elapsedMs]),
    times.map(at => [at, -300, "finished", null]));
  assert.deepEqual(replay.later.map(e => e.payload.amendment), [
    { kind: "correction", originalEventId: id, reason: "Checked source 0" },
    { kind: "correction", originalEventId: id, reason: "Checked source 1" },
    { kind: "late-note" },
  ]);
  assert.equal(replay.later[2].id, late.id);
  assert.deepEqual(db.note(id).versions.map(v => v.body), [bodies[1], bodies[0], "Two blank records"]);
  assert.equal(db.snapshot("").notes.length, 1);
  assert.equal(changes(db, { sessionId: other }).archivePage.total, 0);
  assert.equal(changes(db, { amendmentDate: "2026-12-02" }).archivePage.total, 0);
  assert.deepEqual(changes(db, { amendmentDate: "2026-12-01" }).amendments.map(c => [c.body, c.originalBody]),
    [[bodies[2], null], [bodies[1], "Two blank records"], [bodies[0], "Two blank records"]]);
  for (const [i, search] of ["source 0", "DELIVERY", "both orders"].entries()) {
    const [hit] = changes(db, { search, sessionId, amendmentDate: "2026-12-01" }).amendments;
    assert.equal(hit.id, replay.later[i].id);
  }
});

test("failed and retried changes preserve session scope, history, and a single late-note identity", t => {
  const db = new Store(":memory:");
  t.after(() => db.close());
  const sessionId = start(db, "Recorded");
  const id = randomUUID();
  db.addNote({ sessionId, id, body: "Original" });
  const late = { sessionId, id: randomUUID(), body: "Follow-up", reason: "Confirmed later" };
  const edit = { sessionId, id, expectedUpdatedAt: db.note(id).updatedAt, body: "Revision", reason: "Looked again" };
  assert.throws(() => db.addLateNote(late), /finished session/);
  assert.throws(() => db.editNote(edit), /after a session finishes/);
  db.finish(sessionId);
  const other = start(db, "Other");
  db.finish(other);
  assert.throws(() => db.editNote({ ...edit, sessionId: other }), /unavailable in that session/);
  assert.throws(() => db.addLateNote({ ...late, id }), /different entry/);
  assert.throws(() => db.addLateNote({ ...late, body: " " }), /valid late note/);
  assert.throws(() => db.addLateNote({ ...late, reason: "x".repeat(2001) }), /valid reason/);
  assert.throws(() => changes(db, { amendmentDate: "2026-02-30" }), /Invalid change date/);
  db.editNote(edit);
  assert.throws(() => db.editNote({ ...edit, body: "Unseen change" }), /changed elsewhere/);
  assert.throws(() => db.editNote({ ...edit, reason: "Different reason" }), /Change the note text/);
  db.addLateNote(late);
  assert.throws(() => db.addLateNote({ ...late, sessionId: other }), /different entry/);
  assert.throws(() => db.addLateNote({ ...late, reason: "" }), /different entry/);
  assert.deepEqual(changes(db).amendments.map(c => c.reason), [late.reason, edit.reason]);
  assert.deepEqual(db.note(id).versions.map(v => v.body), ["Revision", "Original"]);
});

test("legacy post-finish edits remain navigable and page with new changes by actual date", t => {
  const directory = mkdtempSync(join(tmpdir(), "st-legacy-corrections-"));
  const file = join(directory, "archive.sqlite");
  const db = new Store(file);
  t.after(() => { db.close(); rmSync(directory, { recursive: true, force: true }); });
  const sessionId = start(db, "Same title");
  const id = randomUUID();
  db.addNote({ sessionId, id, body: "Original" });
  db.editNote({ id, body: "Edit during session", expectedUpdatedAt: db.note(id).updatedAt });
  db.finish(sessionId);
  const fixture = new DatabaseSync(file);
  try {
    fixture.prepare(`INSERT INTO session_events (id, session_id, sequence, sequence_source, occurred_at, kind, payload)
      VALUES (?, ?, 5, 'reconstructed', '2022-02-05T00:05:00.000Z', 'note.edited', ?)`)
      .run(id + ":edit:2", sessionId, JSON.stringify({ noteId: id, body: "Historical correction" }));
  } finally { fixture.close(); }
  for (let i = 0; i < 10; i++) db.addLateNote({ sessionId, id: randomUUID(), body: "Later " + i });
  const page = changes(db, { page: 2 });
  assert.deepEqual([page.archivePage.total, page.archivePage.pages, page.amendments.length], [11, 2, 1]);
  const [legacy] = changes(db, { amendmentDate: "2022-02-05" }).amendments;
  assert.deepEqual([legacy.id, legacy.sequence, legacy.originalBody, legacy.utcOffsetMinutes, legacy.reason],
    [id + ":edit:2", 5, "Original", null, null]);
  assert.equal(page.amendments[0].id, legacy.id);
});

test("a backward clock changes the correction's search date without backdating replay or reusing a version token", t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-06-15T12:00:00Z") });
  t.mock.method(Date.prototype, "getTimezoneOffset", () => 0);
  const db = new Store(":memory:");
  t.after(() => db.close());
  const sessionId = start(db, "Clock reset");
  const id = randomUUID();
  db.addNote({ sessionId, id, body: "Before" });
  const expectedUpdatedAt = db.note(id).updatedAt;
  db.finish(sessionId);
  const earlier = "2026-06-14T11:00:00.000Z";
  t.mock.timers.setTime(Date.parse(earlier));
  db.editNote({ id, expectedUpdatedAt, body: "After" });
  const [hit] = changes(db, { amendmentDate: "2026-06-14" }).amendments;
  assert.equal(hit.occurredAt, earlier);
  assert.ok(db.note(id).updatedAt > expectedUpdatedAt);
  const { markers, later } = buildTimeline(db.sessionEvents({ sessionId }).events);
  assert.equal(markers.at(-1).entry.body, "Before");
  assert.equal(later[0].id, hit.id);
});
