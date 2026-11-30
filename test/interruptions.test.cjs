const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { mkdtempSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { Store, HEARTBEAT_MS } = require("../dist/store.js");

const epoch = Date.parse("2026-01-01T09:00:00Z");
const stamp = ms => new Date(epoch + ms).toISOString();

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), "session-tape-interruption-"));
  const path = join(dir, "archive.sqlite");
  t.mock.timers.enable({ apis: ["Date"], now: epoch });
  let mono = 0;
  let notifications = 0;
  const open = () => new Store(path, () => mono, { onPhaseChange() { notifications++; } });
  let db = open();
  db.start("Unattended clock");
  const id = db.snapshot("").active.id;
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  return {
    get db() { return db; }, get notifications() { return notifications; }, id, path,
    at(time, wall = time) { mono = time; t.mock.timers.setTime(epoch + wall); },
    restart() { db.close(); db = open(); },
    events() { return db.sessionEvents({ sessionId: id }).events; },
    note() { db.addNote({ sessionId: id, id: randomUUID(), body: "Observed" }); },
    startBreak() { db.startBreak({ sessionId: id, expectedSequence: db.snapshot("").active.phaseSequence, minutes: 1 }); },
  };
}

test("unclean restart pauses from the last save, retains the note and consumes the recovery once", t => {
  const s = setup(t);
  s.at(15000);
  s.db.checkpoint("heartbeat");
  s.at(18000);
  s.note();
  s.at(0, 798000); // A different process has a fresh monotonic origin.
  s.restart();
  const { active, clock, notes } = s.db.snapshot("");
  assert.equal(active.phase, "paused");
  assert.equal(notes[0].body, "Observed");
  assert.deepEqual(clock, { focusMs: 18000, pausedMs: 0, breakMs: 0, totalMs: 798000, partial: true,
    unverified: { knownMs: 780000, unknownIntervals: 0 } });
  const events = s.events();
  assert.deepEqual(events.at(-1).payload.interruption, { observation: "unclean-restart",
    lastObservedAt: stamp(18000), observedAgainAt: stamp(798000), unverifiedMs: 780000 });
  s.restart();
  s.restart();
  assert.deepEqual(s.events(), events);
  s.at(2000, 800000);
  s.db.changePhase({ sessionId: s.id, expectedSequence: active.phaseSequence, phase: "focus" });
  s.at(5000, 803000);
  s.db.finish(s.id);
  assert.deepEqual(s.events().at(-1).payload, { focusMs: 21000, breakMs: 0, pausedMs: 2000,
    unverified: { knownMs: 780000, unknownIntervals: 0 } });
});

for (const first of ["heartbeat", "snapshot", "break callback", "note", "stale resume", "quit"]) {
  test(`a 13-minute silent gap is reconciled before the first ${first}`, t => {
    const s = setup(t);
    s.at(1000);
    s.startBreak();
    const target = { sessionId: s.id, expectedSequence: s.db.snapshot("").active.phaseSequence, phase: "focus" };
    s.at(15000);
    s.db.checkpoint("heartbeat");
    s.at(795000);
    switch (first) {
      case "heartbeat": s.db.checkpoint("heartbeat"); break;
      case "snapshot": s.db.snapshot(""); break;
      case "break callback": s.db.expireBreak(); break;
      case "note": s.note(); break;
      case "stale resume": assert.throws(() => s.db.changePhase(target), /phase changed/); break;
      case "quit": s.db.checkpoint("quit"); s.restart(); break;
    }
    assert.equal(s.notifications, 1);
    assert.equal(s.db.snapshot("").active.phase, "paused");
    assert.deepEqual(s.db.snapshot("").clock, { focusMs: 1000, breakMs: 14000, pausedMs: 0, totalMs: 795000,
      partial: true, unverified: { knownMs: 780000, unknownIntervals: 0 } });
    const log = s.events();
    const ends = log.filter(e => e.kind === "break.ended");
    assert.equal(ends.length, 1);
    assert.equal(ends[0].payload.effectiveAt, stamp(61000));
    assert.equal(ends[0].payload.reason, "missed-during-interruption");
    const gaps = log.filter(e => e.payload.interruption);
    assert.deepEqual(gaps.map(e => e.payload.interruption), [{ observation: "heartbeat-gap", lastObservedAt: stamp(15000),
      observedAgainAt: stamp(795000), unverifiedMs: 780000 }]);
    if (first === "note") assert.equal(log.at(-1).phase, "paused");
  });
}

test("heartbeat jitter below two periods is tolerated and the boundary pauses exactly once", t => {
  const s = setup(t);
  s.at(2 * HEARTBEAT_MS - 1);
  s.db.checkpoint("heartbeat");
  assert.equal(s.db.snapshot("").active.phase, "focus");
  s.at(4 * HEARTBEAT_MS - 1);
  s.db.checkpoint("heartbeat");
  assert.equal(s.db.snapshot("").active.phase, "paused");
  assert.equal(s.db.snapshot("").clock.focusMs, 2 * HEARTBEAT_MS - 1);
  assert.equal(s.notifications, 1);
});

test("wall-only jumps and wall-clock rollback yield unknown durations", t => {
  const s = setup(t);
  s.at(15000);
  s.db.checkpoint("heartbeat");
  s.at(15000, 795000);
  s.db.checkpoint("heartbeat");
  s.at(46000, 700000);
  s.db.checkpoint("heartbeat");
  assert.deepEqual(s.db.snapshot("").clock, { focusMs: 15000, breakMs: 0, pausedMs: 0, totalMs: 15000,
    partial: true, unverified: { knownMs: 0, unknownIntervals: 2 } });
  assert.deepEqual(s.events().filter(e => e.payload.interruption).map(e => e.payload.interruption.unverifiedMs), [null, null]);
});

test("an orderly quit restores a break and a later crash before the next heartbeat still pauses it", t => {
  const s = setup(t);
  s.startBreak();
  s.at(5000);
  s.db.checkpoint("quit");
  s.at(10000);
  s.restart();
  assert.equal(s.db.snapshot("").active.phase, "break");
  assert.equal(s.db.breakRemainingMs(), 50000);
  assert.equal(s.events().length, 2);
  s.at(12000);
  s.restart();
  assert.equal(s.db.snapshot("").active.phase, "paused");
  assert.equal(s.events().at(-1).payload.interruption.unverifiedMs, 2000);
  assert.equal(s.events().at(-2).payload.reason, "unobserved-interruption");
});

test("failed reconciliation can retry without crediting the gap or leaving a partial break end", t => {
  const s = setup(t);
  s.startBreak();
  s.at(10000);
  s.db.checkpoint("heartbeat");
  s.at(120000);
  const raw = new DatabaseSync(s.path);
  try {
    raw.exec(`CREATE TRIGGER reject_gap BEFORE INSERT ON session_events WHEN NEW.kind='session.paused'
      BEGIN SELECT RAISE(ABORT, 'disk full'); END;`);
    assert.throws(() => s.db.checkpoint("heartbeat"), /disk full/);
    assert.deepEqual(s.events().map(e => e.kind), ["session.started", "break.started"]);
    assert.equal(s.notifications, 0);
    raw.exec("DROP TRIGGER reject_gap");
    s.at(125000);
    s.db.checkpoint("heartbeat");
    assert.equal(s.notifications, 1);
    assert.equal(s.db.snapshot("").clock.breakMs, 10000);
    assert.equal(s.events().at(-1).payload.interruption.unverifiedMs, 115000);
  } finally { raw.close(); }
});

test("a second outage after an earlier recovery adds only the new interval", t => {
  const s = setup(t);
  s.at(15000);
  s.db.checkpoint("heartbeat");
  s.at(40000);
  s.restart();
  s.at(40010);
  s.restart();
  assert.equal(s.events().filter(e => e.payload.interruption).length, 1);
  s.at(160000);
  s.restart();
  assert.deepEqual(s.events().filter(e => e.payload.interruption).map(e => e.payload.interruption.unverifiedMs),
    [25000, 120000]);
  assert.equal(s.db.snapshot("").clock.totalMs, 160000);
});

test("a newer timed note in an older archive sets the crash boundary without double-counting", t => {
  const s = setup(t);
  s.at(15000);
  s.db.checkpoint("heartbeat");
  const raw = new DatabaseSync(s.path);
  try {
    const old = raw.prepare("SELECT * FROM session_checkpoints").get();
    s.at(18000);
    s.note();
    // In the previous release a note did not advance the separate heartbeat row.
    raw.prepare("UPDATE session_checkpoints SET phase_ms=?, total_ms=?, observed_at=?")
      .run(old.phase_ms, old.total_ms, old.observed_at);
    s.at(798000);
    s.restart();
    assert.equal(s.db.snapshot("").clock.totalMs, 798000);
    assert.equal(s.db.snapshot("").clock.focusMs, 15000);
    assert.equal(s.events().at(-1).payload.interruption.lastObservedAt, stamp(18000));
  } finally { raw.close(); }
});

test("after clock rollback a crash has unknown duration and still preserves measured focus", t => {
  const s = setup(t);
  s.at(15000);
  s.db.checkpoint("heartbeat");
  s.at(0, -5000);
  s.restart();
  assert.equal(s.db.snapshot("").active.phase, "paused");
  assert.equal(s.db.snapshot("").clock.focusMs, 15000);
  assert.equal(s.events().at(-1).payload.interruption.unverifiedMs, null);
});

test("an on-time heartbeat settles a reached break deadline before a later silent gap", t => {
  const s = setup(t);
  s.startBreak();
  for (const ms of [15000, 30000, 45000, 62000]) {
    s.at(ms);
    s.db.checkpoint("heartbeat");
  }
  s.at(122000);
  s.db.checkpoint("heartbeat");
  assert.deepEqual(s.events().filter(e => e.kind === "break.ended").map(e => e.payload.reason), ["expired"]);
  assert.deepEqual(s.db.snapshot("").clock, { focusMs: 2000, breakMs: 60000, pausedMs: 0, totalMs: 122000,
    partial: true, unverified: { knownMs: 60000, unknownIntervals: 0 } });
});

test("a wake without a suspend notification checks the missed heartbeat immediately", t => {
  const s = setup(t);
  s.at(15000);
  s.db.checkpoint("heartbeat");
  s.at(795000);
  assert.equal(s.db.wake(), true);
  assert.equal(s.db.wake(), false);
  assert.equal(s.db.snapshot("").active.phase, "paused");
  assert.equal(s.events().at(-1).payload.interruption.observation, "heartbeat-gap");
});

test("legacy reconstructed timestamps cannot establish a crash duration", t => {
  const s = setup(t);
  const raw = new DatabaseSync(s.path);
  try {
    raw.exec(`DELETE FROM session_checkpoints;
      UPDATE session_events SET sequence_source='reconstructed', elapsed_ms=NULL, utc_offset_minutes=NULL, phase=NULL`);
    s.at(3600000);
    s.restart();
    const { active, clock } = s.db.snapshot("");
    assert.equal(active.phase, "paused");
    assert.equal(clock.totalMs, 0);
    assert.deepEqual(clock.unverified, { knownMs: 0, unknownIntervals: 1 });
    assert.deepEqual(s.events().at(-1).payload.interruption,
      { observation: "unclean-restart", lastObservedAt: null, observedAgainAt: stamp(3600000), unverifiedMs: null });
  } finally { raw.close(); }
});
