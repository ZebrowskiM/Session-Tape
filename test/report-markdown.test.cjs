const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const sharp = require("sharp");
const { Store } = require("../dist/store.js");
const { prepareImage } = require("../dist/note-image.js");
const { renderMarkdownReport } = require("../dist/report-markdown.mjs");

function edit(store, id, body, reason) {
  store.editNote({ id, body, reason, expectedUpdatedAt: store.note(id).updatedAt });
}

test("Markdown preserves original wording and links each edit to its exact event, including late entries", t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-06-15T20:45:00Z") });
  t.mock.method(Date.prototype, "getTimezoneOffset", () => -330);
  let now = 0;
  const store = new Store(":memory:", () => now);
  t.after(() => store.close());
  store.start("CSV review\n# Fake heading");
  const sessionId = store.snapshot("").active.id;
  const id = randomUUID();
  const body = "Ship-by? — 注記\r\n\r\n[order](https://example.invalid)\n<img src=x>\n~~~\n# Fake event";
  store.addNote({ sessionId, id, body });
  edit(store, id, "Keep both flagged rows");
  now = 3000;
  t.mock.timers.setTime(Date.parse("2026-06-15T20:45:03Z"));
  store.finish(sessionId);
  const before = renderMarkdownReport(store.reportSnapshot(sessionId), { includeImages: false }).markdown;
  t.mock.timers.setTime(Date.parse("2026-06-16T08:00:00Z"));
  edit(store, id, "The blank field was delivery date", "[Check](fake)\n<div>reason</div>");
  edit(store, id, "Correction: the blank field was ship-by date");
  const lateId = randomUUID();
  store.addLateNote({ sessionId, id: lateId, body: "Sent the handoff" });
  const snapshot = store.reportSnapshot(sessionId);
  const { markdown } = renderMarkdownReport(snapshot, { includeImages: false });

  const [original, amendments] = markdown.split("## Amendments after finish");
  assert.equal(original.split("## Original timeline")[1], before.split("## Original timeline")[1].split("## Amendments after finish")[0]);
  assert.ok(original.includes("    CSV review\n    # Fake heading"));
  assert.ok(original.includes("    Ship-by? — 注記\n    \n    [order](https://example.invalid)\n    <img src=x>\n    ~~~\n    # Fake event"));
  assert.ok(original.includes("    Keep both flagged rows"));
  assert.ok(amendments.includes("    [Check](fake)\n    <div>reason</div>"));
  assert.match(original, /recorded 2026-06-16T02:15:00.000 UTC\+05:30 · elapsed 0 ms/);
  assert.match(amendments, /UTC 2026-06-16T08:00:00.000Z .* · elapsed unknown/);
  assert.match(amendments, /Event 7 · Late note/);
  assert.ok(amendments.includes("    Sent the handoff"));
  assert.match(original, /Focus: 3 s\n- Paused: 0 ms\n- Break: 0 ms/);
  assert.deepEqual([...markdown.matchAll(/<a id="event-(\d+)"><\/a>/g)].map(m => Number(m[1])), [1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual([...markdown.matchAll(/\[Event (\d+)\]\(#event-(\d+)\)/g)].map(m => m.slice(1)),
    [["2", "2"], ["2", "2"], ["2", "2"]]);
  for (const event of [...snapshot.originalEvents, ...snapshot.amendments]) assert.ok(markdown.includes("    " + event.id + "\n"));
});

test("identical note wording still resolves by original event ID", t => {
  const store = new Store(":memory:");
  t.after(() => store.close());
  store.start("Two rows");
  const sessionId = store.snapshot("").active.id;
  const first = randomUUID(), second = randomUUID();
  for (const id of [first, second]) store.addNote({ sessionId, id, body: "Flagged row" });
  store.finish(sessionId);
  edit(store, second, "Keep the second row");
  edit(store, first, "Keep the first row");
  const snapshot = store.reportSnapshot(sessionId);
  const { markdown } = renderMarkdownReport(snapshot, { includeImages: false });
  assert.deepEqual([...markdown.matchAll(/Original entry: (.*)/g)].map(m => m[1]),
    ["[Event 3](#event-3)", "[Event 2](#event-2)"]);
  snapshot.amendments[0].payload.amendment.originalEventId = randomUUID();
  assert.throws(() => renderMarkdownReport(snapshot, { includeImages: false }), /original event.*missing/);
});

test("image links match the portable asset list and disappear when images are omitted", async t => {
  const store = new Store(":memory:");
  t.after(() => store.close());
  store.start("Snips");
  const sessionId = store.snapshot("").active.id;
  const ids = [];
  for (const format of ["png", "jpeg"]) {
    const bytes = await sharp({ create: { width: 3, height: 2, channels: 3, background: "yellow" } }).toFormat(format).toBuffer();
    const image = await prepareImage(bytes);
    ids.push(image.id);
    store.addNote({ sessionId, id: randomUUID(), body: "", imageId: image.id }, image);
  }
  store.finish(sessionId);
  const report = store.reportSnapshot(sessionId);
  const included = renderMarkdownReport(report, { includeImages: true });
  assert.deepEqual(included.assets, [{ imageId: ids[0], path: "assets/image-2.png" }, { imageId: ids[1], path: "assets/image-3.jpg" }]);
  for (const asset of included.assets) {
    assert.ok(included.markdown.includes(`[Open attached image (3 × 2)](${asset.path})`));
    assert.ok(store.noteImage(asset.imageId, false).bytes.length);
  }
  const omitted = renderMarkdownReport(report, { includeImages: false });
  assert.deepEqual(omitted.assets, []);
  assert.doesNotMatch(omitted.markdown, /assets\/|note-image:|file:\/\//);
  assert.equal(omitted.markdown.match(/Image omitted from this report\./g).length, 2);
  assert.match(omitted.markdown, /No amendments recorded/);
});

test("legacy and interrupted sessions distinguish unknown timing from measured zero", t => {
  const store = new Store(":memory:");
  t.after(() => store.close());
  store.start("Older archive");
  const sessionId = store.snapshot("").active.id;
  store.finish(sessionId);
  const report = store.reportSnapshot(sessionId);
  for (const event of report.originalEvents) {
    event.sequenceSource = "reconstructed";
    event.elapsedMs = event.utcOffsetMinutes = null;
    event.phase = null;
  }
  report.timing = { focusMs: null, pausedMs: 0, breakMs: null, elapsedMs: null, unverified: null };
  const legacy = renderMarkdownReport(report, { includeImages: false }).markdown;
  assert.match(legacy, /Focus: unknown\n- Paused: 0 ms\n- Break: unknown\n- Elapsed at finish: unknown/);
  assert.match(legacy, /no gap summary recorded/);
  assert.match(legacy, /recorded offset unknown · elapsed unknown/);
  assert.match(legacy, /Phase: unknown · Sequence: reconstructed/);
  report.timing.unverified = { knownMs: 10000, unknownIntervals: 1 };
  assert.match(renderMarkdownReport(report, { includeImages: false }).markdown, /Unverified time: 10 s known · intervals of unknown duration: 1/);
});
