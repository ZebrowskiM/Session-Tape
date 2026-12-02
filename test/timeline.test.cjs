const test = require("node:test");
const assert = require("node:assert/strict");
const { buildTimeline, Playback } = require("../dist/timeline.mjs");

function event(sequence, kind, elapsedMs, phase, payload = {}, wall = elapsedMs ?? 0) {
  return { sequence, kind, elapsedMs, phase, payload, occurredAt: new Date(1700000000000 + wall).toISOString() };
}

function session() {
  return [
    event(1, "session.started", 0, "focus"),
    event(2, "note.added", 1000, "focus", { noteId: "a", body: "Original", imageId: "image" }),
    event(3, "note.edited", 1000, "focus", { noteId: "a", body: "Checked" }),
    event(4, "break.started", 1000, "break"),
    event(5, "break.ended", 3000, "focus"),
    event(6, "session.paused", 3200, "paused"),
    event(7, "session.resumed", 3700, "focus"),
    event(8, "session.finished", 4000, "finished"),
    event(9, "note.edited", null, "finished", { noteId: "a", body: "Next-day correction" }, -1000),
  ];
}

test("sequence distinguishes tied events and keeps later changes outside the original replay", () => {
  const { markers, later } = buildTimeline(session());
  assert.deepEqual(later.map(e => e.sequence), [9]);
  assert.equal(markers[1].entry.body, "Original");
  for (const marker of markers.slice(2)) assert.deepEqual(marker.entry, { body: "Checked", imageId: "image" });
  const player = new Playback(markers);
  player.select(1);
  assert.equal(markers[player.index].event.sequence, 2);
  player.seek(1000);
  assert.equal(markers[player.index].event.sequence, 4);
  assert.equal(markers[player.index].phase, "break");
  player.seek(3200);
  assert.equal(markers[player.index].phase, "paused");
  player.seek(999);
  assert.equal(markers[player.index].entry, null);
});

test("rate changes settle the old rate, pause freezes time, and replay clamps at Finish", () => {
  const p = new Playback(buildTimeline(session()).markers);
  p.play(50);
  p.setRate(5, 550);
  assert.equal(p.position, 500);
  p.pause(650);
  p.tick(9250);
  assert.equal(p.position, 1000);
  p.play(10000);
  p.setRate(20, 10100);
  assert.equal(p.position, 1500);
  p.tick(12000);
  assert.deepEqual([p.position, p.index, p.playing], [4000, 7, false]);
  p.restart(13000);
  assert.deepEqual([p.position, p.index, p.playing], [0, 0, false]);
  p.play(14000);
  p.restart(14100);
  p.tick(14125);
  assert.equal(p.position, 500);
  p.seek(99999);
  assert.equal(p.position, 4000);
  p.play(20000);
  assert.deepEqual([p.position, p.index, p.playing], [0, 0, true]);
});

test("missing elapsed offsets use bounded timestamp estimates without changing recorded events", () => {
  const log = [
    event(1, "session.started", null, null),
    event(2, "note.added", null, null, { noteId: "a", body: "First" }, 9000),
    event(3, "session.paused", 3000, "paused", {}, 9500),
    event(4, "session.resumed", null, "focus", {}, 9400),
    event(5, "session.finished", null, "finished", {}, 10500),
  ];
  assert.deepEqual(buildTimeline(log).markers.map(m => m.offset), [0, 3000, 3000, 3000, 4000]);
  assert.deepEqual(log.map(e => e.elapsedMs), [null, null, 3000, null, null]);
  assert.throws(() => buildTimeline(log.slice(0, 3)), /finish marker/);
});

test("a zero-duration session can select each marker and play to the exact end", () => {
  const p = new Playback(buildTimeline([event(1, "session.started", 0, "focus"),
    event(2, "session.finished", 0, "finished")]).markers);
  p.play(100);
  p.tick(100);
  assert.deepEqual([p.position, p.index, p.playing], [0, 1, false]);
  p.select(0);
  assert.equal(p.index, 0);
});
