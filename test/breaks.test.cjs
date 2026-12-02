const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { mkdtempSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { Store } = require("../dist/store.js");

const epoch = Date.UTC(2026, 0, 1);

function setup(t, wallStart = epoch) {
  const dir = mkdtempSync(join(tmpdir(), "session-tape-break-"));
  const path = join(dir, "archive.sqlite");
  let mono = 0;
  t.mock.timers.enable({ apis: ["Date"], now: wallStart });
  const clock = () => mono;
  let db = new Store(path, clock);
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  db.start("CSV review");
  const sessionId = db.snapshot("").active.id;
  const target = () => ({ sessionId, expectedSequence: db.snapshot("").active.phaseSequence });
  return {
    get db() { return db; }, path, sessionId, target,
    events: () => db.sessionEvents({ sessionId }).events,
    start: (minutes = 1) => db.startBreak({ ...target(), minutes }),
    setTime(time, wall = time) { mono = time; t.mock.timers.setTime(wallStart + wall); },
    reopen() { db.close(); db = new Store(path, clock); },
  };
}

test("presets and custom durations validate against the active focus phase", t => {
  const s = setup(t);
  for (const minutes of [0, -5, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER, "5"]) {
    assert.throws(() => s.start(minutes), /minutes|duration/);
  }
  for (const minutes of [5, 10, 15, 7]) {
    const start = s.target();
    s.db.startBreak({ ...start, minutes });
    assert.equal(s.db.snapshot("").breakRemainingMs, minutes * 60000);
    assert.throws(() => s.db.startBreak({ ...start, minutes }), /phase changed/);
    assert.throws(() => s.start(), /Resume focus/);
    const end = { ...s.target(), phase: "focus" };
    s.db.changePhase(end);
    s.db.changePhase(end);
    assert.equal(s.db.expireBreak(), false);
  }
  s.db.changePhase({ ...s.target(), phase: "paused" });
  assert.throws(() => s.start(5), /Resume focus/);
  assert.deepEqual(s.events().filter(e => e.kind === "break.ended").map(e => e.payload.reason), Array(4).fill("early"));
});

for (const first of ["timer", "end early", "finish", "add note", "edit note"]) {
  test(`delayed expiry racing ${first} records one effective boundary`, t => {
    const s = setup(t);
    s.setTime(1000);
    s.start();
    const early = { ...s.target(), phase: "focus" };
    const note = { id: randomUUID(), sessionId: s.sessionId, body: "Flagged for review." };
    s.setTime(3000);
    s.db.addNote(note);
    const version = s.db.snapshot("").notes[0].updatedAt;
    s.db.editNote({ id: note.id, body: "Both flagged.", expectedUpdatedAt: version });
    s.setTime(64000);
    if (first === "timer") assert.equal(s.db.expireBreak(), true);
    if (first === "end early") s.db.changePhase(early);
    if (first === "finish") s.db.finish(s.sessionId);
    if (first === "add note") s.db.addNote({ ...note, id: randomUUID() });
    if (first === "edit note") s.db.editNote({ id: note.id, body: "Checked.", expectedUpdatedAt: s.db.snapshot("").notes[0].updatedAt });
    assert.equal(s.db.expireBreak(), false);
    if (first !== "finish") {
      s.db.changePhase(early);
      s.db.finish(s.sessionId);
    }
    const events = s.events();
    assert.deepEqual(events.filter(e => e.kind === "break.ended").map(e => [e.phase, e.elapsedMs, e.payload]), [
      ["focus", 61000, { focusMs: 1000, pausedMs: 0, breakMs: 60000, startSequence: 2, reason: "expired",
        effectiveAt: new Date(epoch + 61000).toISOString(), processedAt: new Date(epoch + 64000).toISOString() }],
    ]);
    assert.deepEqual(events.filter(e => e.kind.startsWith("note.")).map(e => e.phase),
      first.endsWith("note") ? ["break", "break", "focus"] : ["break", "break"]);
    assert.deepEqual(events.at(-1).payload, { focusMs: 4000, pausedMs: 0, breakMs: 60000 });
  });
}

test("early end and Finish use measured time across a backward wall clock jump", t => {
  const s = setup(t);
  s.start();
  const firstEnd = { ...s.target(), phase: "focus" };
  s.setTime(16000, -3600000);
  assert.equal(s.db.breakRemainingMs(), 44000);
  s.db.changePhase(firstEnd);
  s.setTime(17000, -3599000);
  s.start();
  assert.throws(() => s.db.changePhase(firstEnd), /phase changed/);
  s.setTime(27000, -3589000);
  s.db.finish(s.sessionId);
  assert.equal(s.db.expireBreak(), false);
  const ends = s.events().filter(e => e.kind === "break.ended");
  assert.deepEqual(ends.map(e => [e.phase, e.payload.reason, e.payload.breakMs]), [
    ["focus", "early", 16000], ["finished", "finish", 26000],
  ]);
  assert.ok(ends.every(e => e.payload.effectiveAt === e.occurredAt && e.payload.processedAt === e.occurredAt));
  assert.deepEqual(s.events().at(-1).payload, { focusMs: 1000, pausedMs: 0, breakMs: 26000 });
});

test("failed Finish rolls back the break end and restores its live countdown", t => {
  const s = setup(t);
  s.start();
  s.setTime(10000);
  const raw = new DatabaseSync(s.path);
  try {
    raw.exec(`CREATE TRIGGER reject_finish BEFORE INSERT ON session_events WHEN NEW.kind='session.finished'
      BEGIN SELECT RAISE(ABORT, 'finish failed'); END;`);
    assert.throws(() => s.db.finish(s.sessionId), /finish failed/);
    assert.deepEqual(s.events().map(e => e.kind), ["session.started", "break.started"]);
    assert.equal(s.db.breakRemainingMs(), 50000);
    raw.exec("DROP TRIGGER reject_finish");
    s.setTime(15000);
    s.db.finish(s.sessionId);
    assert.equal(s.events().at(-1).payload.breakMs, 15000);
  } finally { raw.close(); }
});

test("reopening before a deadline restores the countdown and measures only observed time", t => {
  const s = setup(t);
  s.start();
  s.setTime(20000);
  s.reopen();
  assert.equal(s.db.breakRemainingMs(), 40000);
  s.setTime(61000);
  assert.equal(s.db.expireBreak(), true);
  s.db.finish(s.sessionId);
  assert.deepEqual(s.events().at(-1).payload, { focusMs: 1000, breakMs: 40000, pausedMs: 0 });
});

test("reopening an overdue break records the intended deadline once and pauses uncertain time", t => {
  const s = setup(t);
  s.setTime(500);
  s.start();
  s.setTime(86400000);
  s.reopen();
  assert.equal(s.db.snapshot("").active.phase, "paused");
  s.reopen();
  s.setTime(86401000);
  s.db.finish(s.sessionId);
  const ends = s.events().filter(e => e.kind === "break.ended");
  assert.equal(ends.length, 1);
  assert.deepEqual(ends[0].payload, { focusMs: 500, pausedMs: 0, breakMs: 0, startSequence: 2,
    reason: "overdue-on-reopen", effectiveAt: new Date(epoch + 60500).toISOString(),
    processedAt: new Date(epoch + 86400000).toISOString() });
  assert.equal(ends[0].elapsedMs, null);
  assert.deepEqual(s.events().at(-1).payload, { focusMs: 500, pausedMs: 1000, breakMs: 0 });
});

for (const finishFirst of [true, false]) {
  const order = finishFirst ? "Finish then End early" : "End early then Finish";
  test(`${order} at the exact deadline closes one break`, t => {
    const s = setup(t);
    s.start(5);
    const early = { ...s.target(), phase: "focus" };
    s.setTime(300000);
    if (finishFirst) {
      s.db.finish(s.sessionId);
      assert.throws(() => s.db.changePhase(early), /already closed/);
    } else {
      s.db.changePhase(early);
      s.db.finish(s.sessionId);
    }
    assert.equal(s.db.expireBreak(), false);
    assert.deepEqual(s.events().map(e => e.kind), ["session.started", "break.started", "break.ended", "session.finished"]);
    assert.equal(s.events()[2].payload.reason, "expired");
    assert.deepEqual(s.events().at(-1).payload, { focusMs: 0, breakMs: 300000, pausedMs: 0 });
  });
}

test("live clocks sample the active phase and stop break time at its effective deadline", t => {
  const s = setup(t);
  const snapshot = () => s.db.snapshot("");
  s.setTime(1100);
  assert.deepEqual(snapshot().clock, { focusMs: 1100, breakMs: 0, pausedMs: 0, totalMs: 1100, partial: false });
  s.db.changePhase({ ...s.target(), phase: "paused" });
  s.setTime(3400, 100); // Display and storage both follow monotonic time through wall-clock rollback.
  assert.deepEqual(snapshot().clock, { focusMs: 1100, breakMs: 0, pausedMs: 2300, totalMs: 3400, partial: false });
  s.db.changePhase({ ...s.target(), phase: "focus" });
  s.start();
  s.setTime(13400);
  const during = snapshot();
  assert.equal(during.breakRemainingMs, 50000);
  assert.deepEqual(during.clock, { focusMs: 1100, breakMs: 10000, pausedMs: 2300, totalMs: 13400, partial: false });
  const before = s.events();
  s.setTime(65400);
  const due = snapshot();
  assert.equal(due.breakRemainingMs, 0);
  assert.deepEqual(due.clock, { focusMs: 1100, breakMs: 60000, pausedMs: 2300, totalMs: 65400, partial: false });
  assert.deepEqual(s.events(), before);
  s.db.expireBreak();
  const resumed = snapshot();
  assert.equal(resumed.active.phase, "focus");
  assert.deepEqual(resumed.clock, { ...due.clock, focusMs: 3100 });
  s.db.finish(s.sessionId);
  assert.equal(snapshot().clock, null);
  s.db.start("Next review");
  assert.deepEqual(snapshot().clock, { focusMs: 0, breakMs: 0, pausedMs: 0, totalMs: 0, partial: false });
});

test("a reopened total uses the last timed note without assigning its offset to a phase", t => {
  const s = setup(t);
  s.setTime(2000);
  s.db.changePhase({ ...s.target(), phase: "paused" });
  s.setTime(9000);
  s.db.addNote({ id: randomUUID(), sessionId: s.sessionId, body: "Checked during pause." });
  s.setTime(86400000);
  s.reopen();
  assert.deepEqual(s.db.snapshot("").clock, { focusMs: 2000, breakMs: 0, pausedMs: 0, totalMs: 9000, partial: true });
  s.setTime(86403000);
  assert.deepEqual(s.db.snapshot("").clock, { focusMs: 2000, breakMs: 0, pausedMs: 3000, totalMs: 12000, partial: true });
  s.db.changePhase({ ...s.target(), phase: "focus" });
  assert.equal(s.events().at(-1).elapsedMs, null);
  s.setTime(86415000);
  s.db.changePhase({ ...s.target(), phase: "paused" });
  s.reopen();
  // A second restart retains both the original note offset and later checkpointed time.
  assert.deepEqual(s.db.snapshot("").clock, { focusMs: 14000, breakMs: 0, pausedMs: 3000, totalMs: 24000, partial: true });
});

test("opening storage connections preserves a heartbeat without claiming the desktop clock", t => {
  const s = setup(t);
  s.setTime(15000);
  s.db.checkpoint("heartbeat");
  s.setTime(18000);
  s.db.addNote({ id: randomUUID(), sessionId: s.sessionId, body: "Checked the two flagged rows." });
  s.setTime(30000, 86400000);
  s.reopen();
  assert.deepEqual(s.db.snapshot("").clock, { focusMs: 15000, pausedMs: 0, breakMs: 0, totalMs: 18000, partial: true });
  s.setTime(34000);
  s.db.checkpoint("quit");
  s.reopen();
  s.reopen();
  assert.deepEqual(s.db.snapshot("").clock, { focusMs: 19000, pausedMs: 0, breakMs: 0, totalMs: 22000, partial: true });
  assert.deepEqual(s.events().map(e => e.kind), ["session.started", "note.added"]);
  s.setTime(35000);
  s.db.changePhase({ ...s.target(), phase: "paused" });
  s.setTime(50000);
  s.db.checkpoint("heartbeat");
  s.reopen();
  assert.deepEqual(s.db.snapshot("").clock, { focusMs: 20000, pausedMs: 15000, breakMs: 0, totalMs: 38000, partial: true });
});

test("a break keeps its measured time and cannot grow past its duration after wall-clock rollback", t => {
  const s = setup(t);
  s.start();
  s.setTime(45000);
  s.db.checkpoint("quit");
  s.setTime(60000, -300000);
  s.reopen();
  assert.equal(s.db.breakRemainingMs(), 15000);
  s.setTime(75500, -284500);
  s.db.expireBreak();
  assert.deepEqual(s.db.snapshot("").clock, { focusMs: 500, pausedMs: 0, breakMs: 60000, totalMs: 60500, partial: true });
  s.reopen();
  assert.deepEqual(s.db.snapshot("").clock, { focusMs: 500, pausedMs: 0, breakMs: 60000, totalMs: 60500, partial: true });
});

test("a rejected transition checkpoint rolls back the event and a stale process cannot replace it", t => {
  const s = setup(t);
  const raw = new DatabaseSync(s.path);
  const stale = new Store(s.path, () => 0);
  t.after(() => { stale.close(); raw.close(); });
  const read = () => ({ ...raw.prepare("SELECT phase_sequence, observed_at, source, phase_ms, total_ms FROM session_checkpoints").get() });
  s.setTime(15000);
  s.db.checkpoint("heartbeat");
  const heartbeat = read();
  assert.deepEqual(heartbeat, { phase_sequence: 1, observed_at: new Date(epoch + 15000).toISOString(),
    source: "heartbeat", phase_ms: 15000, total_ms: 15000 });
  stale.checkpoint("quit");
  assert.deepEqual(read(), heartbeat);
  raw.exec(`CREATE TRIGGER reject_checkpoint BEFORE UPDATE ON session_checkpoints
    BEGIN SELECT RAISE(ABORT, 'checkpoint unavailable'); END;`);
  s.setTime(19000);
  assert.throws(() => s.db.changePhase({ ...s.target(), phase: "paused" }), /checkpoint unavailable/);
  assert.deepEqual(read(), heartbeat);
  assert.equal(s.db.snapshot("").clock.focusMs, 19000);
  assert.equal(s.events().length, 1);
  raw.exec("DROP TRIGGER reject_checkpoint");
  s.db.changePhase({ ...s.target(), phase: "paused" });
  const paused = read();
  assert.deepEqual(paused, { phase_sequence: 2, observed_at: new Date(epoch + 19000).toISOString(),
    source: "transition", phase_ms: 0, total_ms: 19000 });
  stale.checkpoint("heartbeat");
  assert.deepEqual(read(), paused);
  s.db.finish(s.sessionId);
  stale.checkpoint("heartbeat");
  assert.equal(raw.prepare("SELECT count(*) AS n FROM session_checkpoints").get().n, 0);
});

test("upgrading a v7 active archive starts its checkpoints with measured evidence", t => {
  const s = setup(t);
  s.setTime(9000);
  s.db.addNote({ id: randomUUID(), sessionId: s.sessionId, body: "Flag preserved." });
  const old = new DatabaseSync(s.path);
  try { old.exec("DROP TABLE note_drafts; DROP INDEX session_sleep_gaps; DROP TABLE session_checkpoints; PRAGMA user_version = 7"); } finally { old.close(); }
  s.setTime(90000);
  s.reopen();
  const copy = new DatabaseSync(s.db.upgradeCopyPath, { readOnly: true });
  try {
    assert.equal(copy.prepare("PRAGMA user_version").get().user_version, 7);
    assert.equal(copy.prepare("SELECT body FROM notes").get().body, "Flag preserved.");
    assert.equal(copy.prepare("SELECT name FROM sqlite_schema WHERE name='session_checkpoints'").get(), undefined);
  } finally { copy.close(); }
  s.setTime(95000);
  s.db.checkpoint("heartbeat");
  s.reopen();
  assert.deepEqual(s.db.snapshot("").clock, { focusMs: 5000, pausedMs: 0, breakMs: 0, totalMs: 14000, partial: true });
  assert.equal(s.db.snapshot("").notes[0].body, "Flag preserved.");
});

test("finishing from a second connection keeps the first connection's committed measurement", t => {
  const s = setup(t);
  const other = new Store(s.path, () => 0);
  try {
    s.setTime(15000);
    s.db.checkpoint("heartbeat");
    other.finish(s.sessionId);
    assert.deepEqual(s.events().at(-1).payload, { focusMs: 15000, pausedMs: 0, breakMs: 0 });
    assert.equal(s.db.snapshot("").active, null);
  } finally { other.close(); }
});

const minute = 60000;
for (const ticksDuringSleep of [false, true]) {
  test(`09:00–09:30 split when the monotonic clock ${ticksDuringSleep ? "continues" : "stops"} during sleep`, t => {
    const day = Date.parse("2026-01-01T09:00:00Z");
    const s = setup(t, day);
    s.setTime(10 * minute);
    s.start(5);
    s.setTime(12 * minute);
    s.db.suspend();
    const wake = (ticksDuringSleep ? 25 : 12) * minute;
    s.setTime(wake, 25 * minute);
    s.db.suspend();
    s.db.checkpoint("heartbeat");
    s.db.checkpoint("quit");
    assert.equal(s.db.expireBreak(), false);
    const frozen = s.db.snapshot("").clock;
    assert.equal(frozen.frozen, true);
    assert.equal(frozen.totalMs, 12 * minute);
    assert.equal(frozen.breakMs, 2 * minute);
    assert.equal(s.db.wake(), true);
    assert.equal(s.db.wake(), false);
    let snapshot = s.db.snapshot("");
    assert.equal(snapshot.active.phase, "paused");
    assert.equal(snapshot.breakRemainingMs, null);
    assert.equal(snapshot.clock.totalMs, 25 * minute);
    const [end, pause] = s.events().slice(-2);
    assert.equal(end.kind, "break.ended");
    assert.equal(end.payload.reason, "missed-during-interruption");
    assert.equal(end.payload.startSequence, 2);
    assert.equal(end.payload.effectiveAt, "2026-01-01T09:15:00.000Z");
    assert.equal(end.payload.processedAt, "2026-01-01T09:25:00.000Z");
    assert.equal(end.elapsedMs, null);
    assert.equal(pause.kind, "session.paused");
    assert.deepEqual(pause.payload.interruption, { suspendedAt: "2026-01-01T09:12:00.000Z",
      observedAgainAt: end.payload.processedAt, observation: "resume", unverifiedMs: 13 * minute });
    s.setTime(wake + 2 * minute, 27 * minute);
    s.db.changePhase({ ...s.target(), phase: "focus" });
    s.setTime(wake + 5 * minute, 30 * minute);
    snapshot = s.db.snapshot("");
    const unverified = { knownMs: 13 * minute, unknownIntervals: 0 };
    const measured = { focusMs: 13 * minute, breakMs: 2 * minute, pausedMs: 2 * minute };
    assert.deepEqual(snapshot.clock, { ...measured, unverified, totalMs: 30 * minute, partial: true });
    s.db.finish(s.sessionId);
    s.reopen();
    assert.deepEqual(s.events().at(-1).payload, { ...measured, unverified });
  });
}

test("reopening a suspended archive consumes the marker once and cancels an unexpired break", t => {
  const s = setup(t);
  s.start(5);
  s.setTime(minute);
  s.db.suspend();
  assert.throws(() => s.db.changePhase({ ...s.target(), phase: "focus" }), /after wake recovery/);
  s.setTime(2 * minute);
  s.reopen();
  const events = s.events();
  const end = events.at(-2);
  assert.equal(end.payload.reason, "interrupted-by-sleep");
  assert.equal(end.payload.effectiveAt, new Date(epoch + minute).toISOString());
  assert.equal(events.at(-1).payload.interruption.observation, "reopen");
  assert.equal(events.at(-1).payload.interruption.unverifiedMs, minute);
  assert.equal(s.db.snapshot("").active.phase, "paused");
  s.reopen();
  assert.equal(s.db.wake(), false);
  assert.deepEqual(s.events(), events);
  assert.equal(s.db.snapshot("").clock.totalMs, 2 * minute);
});

test("a rollback leaves an unknown gap and a UTC-offset change preserves a known gap", t => {
  const s = setup(t, Date.parse("2026-11-01T01:50:00-04:00"));
  // Across the fall-back transition 01:55 EDT to 01:05 EST is ten elapsed minutes.
  s.setTime(5 * minute);
  s.db.suspend();
  s.setTime(5 * minute, 15 * minute);
  s.db.wake();
  s.setTime(6 * minute, 16 * minute);
  s.db.suspend();
  s.setTime(7 * minute, -4 * minute);
  s.db.wake();
  s.db.checkpoint("quit");
  s.reopen();
  const gaps = s.events().filter(e => e.payload.interruption).map(e => e.payload.interruption);
  assert.equal(gaps[0].observedAgainAt, new Date("2026-11-01T01:05:00-05:00").toISOString());
  assert.deepEqual(gaps.map(g => g.unverifiedMs), [10 * minute, null]);
  assert.deepEqual(s.db.snapshot("").clock, { focusMs: 5 * minute, breakMs: 0, pausedMs: minute,
    totalMs: 16 * minute, partial: true, unverified: { knownMs: 10 * minute, unknownIntervals: 1 } });
});

test("suspend and wake retries preserve the first observations and commit the gap atomically", t => {
  const s = setup(t);
  const raw = new DatabaseSync(s.path);
  try {
    s.start(1);
    s.setTime(20000);
    raw.exec(`CREATE TRIGGER fail_suspend BEFORE UPDATE ON session_checkpoints WHEN new.source='suspend'
      BEGIN SELECT RAISE(ABORT, 'disk busy'); END`);
    assert.throws(() => s.db.suspend(), /disk busy/);
    s.setTime(90000);
    raw.exec(`DROP TRIGGER fail_suspend;
      CREATE TRIGGER fail_wake BEFORE INSERT ON session_events WHEN new.kind='session.paused'
      BEGIN SELECT RAISE(ABORT, 'storage full'); END`);
    assert.throws(() => s.db.wake(), /storage full/);
    assert.deepEqual(s.events().map(e => e.kind), ["session.started", "break.started"]);
    assert.equal(s.db.snapshot("").clock.breakMs, 20000);
    s.db.checkpoint("heartbeat");
    raw.exec("DROP TRIGGER fail_wake");
    s.setTime(93000);
    assert.equal(s.db.wake(), true);
    assert.equal(s.db.wake(), false);
    assert.deepEqual(s.db.snapshot("").clock, { focusMs: 0, breakMs: 20000, pausedMs: 3000,
      unverified: { knownMs: 70000, unknownIntervals: 0 }, totalMs: 93000, partial: true });
    assert.equal(s.events().filter(e => e.kind === "break.ended").length, 1);
  } finally { raw.close(); }
});

test("a deadline already reached before suspend settles first", t => {
  const s = setup(t);
  s.start(1);
  s.setTime(65000);
  s.db.suspend();
  s.setTime(95000);
  s.db.wake();
  const ends = s.events().filter(e => e.kind === "break.ended");
  assert.deepEqual(ends.map(e => e.payload.reason), ["expired"]);
  assert.deepEqual(s.db.snapshot("").clock, { focusMs: 5000, breakMs: 60000, pausedMs: 0,
    totalMs: 95000, partial: true, unverified: { knownMs: 30000, unknownIntervals: 0 } });
});

test("the v8 upgrade preserves a live heartbeat and the verified copy can still open as v8", t => {
  const s = setup(t);
  s.setTime(15000);
  s.db.checkpoint("heartbeat");
  const raw = new DatabaseSync(s.path);
  try {
    raw.exec(`DROP TABLE note_drafts; DROP INDEX session_sleep_gaps;
      ALTER TABLE session_checkpoints RENAME TO newer_checkpoints;
      CREATE TABLE session_checkpoints (
        session_id TEXT PRIMARY KEY, phase_sequence INTEGER NOT NULL,
        observed_at TEXT NOT NULL, source TEXT NOT NULL CHECK(source IN ('transition','heartbeat','quit')),
        phase_ms INTEGER NOT NULL CHECK(phase_ms >= 0), total_ms INTEGER NOT NULL CHECK(total_ms >= phase_ms),
        FOREIGN KEY (session_id, phase_sequence) REFERENCES session_events(session_id, sequence) ON DELETE CASCADE
      ) STRICT;
      INSERT INTO session_checkpoints SELECT * FROM newer_checkpoints;
      DROP TABLE newer_checkpoints;
      PRAGMA user_version = 8;`);
  } finally { raw.close(); }
  s.setTime(60000);
  s.reopen();
  const copy = new DatabaseSync(s.db.upgradeCopyPath, { readOnly: true });
  try {
    assert.equal(copy.prepare("PRAGMA user_version").get().user_version, 8);
    assert.equal(copy.prepare("SELECT phase_ms FROM session_checkpoints").get().phase_ms, 15000);
  } finally { copy.close(); }
  assert.equal(s.db.snapshot("").clock.focusMs, 15000);
  s.db.suspend();
  s.setTime(64000);
  s.db.wake();
  assert.deepEqual(s.db.snapshot("").clock, { focusMs: 15000, breakMs: 0, pausedMs: 0,
    totalMs: 19000, partial: true, unverified: { knownMs: 4000, unknownIntervals: 0 } });
});

test("another suspend during a failed wake keeps the unsettled interval unverified", t => {
  const s = setup(t);
  const raw = new DatabaseSync(s.path);
  try {
    s.setTime(15000);
    s.db.suspend();
    raw.exec(`CREATE TRIGGER fail_pause BEFORE INSERT ON session_events WHEN new.kind='session.paused'
      BEGIN SELECT RAISE(ABORT, 'disk busy'); END`);
    s.setTime(30000);
    assert.throws(() => s.db.wake(), /disk busy/);
    s.setTime(32000);
    s.db.suspend();
    raw.exec("DROP TRIGGER fail_pause");
    s.setTime(60000);
    assert.equal(s.db.wake(), true);
    assert.deepEqual(s.db.snapshot("").clock, { focusMs: 15000, breakMs: 0, pausedMs: 0,
      totalMs: 60000, partial: true, unverified: { knownMs: 45000, unknownIntervals: 0 } });
  } finally { raw.close(); }
});
