const { test } = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { mkdtempSync, rmSync, existsSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { Store } = require("../dist/store.js");

const base = { view: "entries", search: "", pageSize: 10 };
function search(db, filters) { return db.snapshot({ ...base, ...filters }).searchPage; }
function ids(db, filters) { return search(db, filters).hits.map(hit => hit.id); }
function start(db, title) { db.start(title); return db.snapshot("").active.id; }
function add(db, sessionId, body) {
  const id = randomUUID();
  db.addNote({ id, sessionId, body });
  return id;
}
function profile(t) {
  const directory = mkdtempSync(join(tmpdir(), "st-fts-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return join(directory, "session-tape.sqlite");
}

test("FTS word and literal matches include fragments, Unicode, punctuation and exact revisions", t => {
  const db = new Store(":memory:");
  t.after(() => db.close());
  const a = start(db, "CSV Review");
  const id = add(db, a, 'C++ ORD-1042 ship-by "café"');
  const fragment = add(db, a, "spaceship");
  const and = add(db, a, "AND");
  db.editNote({ id, expectedUpdatedAt: db.note(id).updatedAt, body: "Café aboard ship" });
  db.finish(a);
  const b = start(db, "CSV Review");
  assert.deepEqual(new Set(ids(db, { search: "ship" })), new Set([id, fragment]));
  assert.deepEqual(search(db, { search: "cafe" }).hits[0].events.map(e => e.body),
    ["Café aboard ship", 'C++ ORD-1042 ship-by "café"']);
  for (const word of ["cafe\u0301", "1042", "ORD-1042", "ship-by", '"café"', "C++", "ship aboard"]) {
    assert.deepEqual(ids(db, { search: word }), [id], word);
  }
  assert.deepEqual(ids(db, { search: "AND" }), [and]);
  assert.deepEqual(ids(db, { search: "+++" }), []);
  assert.equal(ids(db, { search: "  " }).length, 3);
  assert.equal(ids(db, { view: "sessions", search: "CSV" }).length, 2);
  assert.deepEqual(ids(db, { view: "sessions", search: "CSV", sessionId: b }), [b + ":start"]);
  assert.equal(ids(db, { view: "sessions", search: "ship" }).length, 0);
  assert.equal(ids(db, { search: "csv", sessionId: a }).length, 3);
  assert.ok(db.snapshot({ ...base, search: "CSV" }).notes.every(n => n.versions.every(v => !v.matchesSearch)));
});

test("an edit, late note and original appear on their own capture dates and at stable target IDs", t => {
  const db = new Store(":memory:");
  t.after(() => db.close());
  const monday = Date.parse("2026-03-10T03:59:59.999Z");
  t.mock.timers.enable({ apis: ["Date"], now: monday });
  t.mock.method(Date.prototype, "getTimezoneOffset", () => 240);
  const sessionId = start(db, "Record");
  const id = add(db, sessionId, "Both rows were blank");
  db.finish(sessionId);
  t.mock.timers.setTime(monday + 1);
  db.editNote({ id, expectedUpdatedAt: db.note(id).updatedAt, body: "Both dates were blank", reason: "Checked column" });
  const late = randomUUID();
  db.addLateNote({ id: late, sessionId, body: "Both orders kept" });
  const filter = { sessionId, from: "2026-03-09", to: "2026-03-09", zone: "recorded" };
  assert.deepEqual(ids(db, filter), [id]);
  assert.deepEqual(ids(db, { ...filter, zone: "utc" }), []);
  const tuesday = { ...filter, from: "2026-03-10", to: "2026-03-10" };
  const result = search(db, { ...tuesday, type: "correction", search: "column" }).hits[0];
  assert.equal(result.events[0].originalBody, "Both rows were blank");
  assert.equal(result.id, db.sessionEvents({ sessionId }).events[3].id);
  assert.deepEqual(ids(db, { ...tuesday, view: "changes", type: "late-note" }), [late]);
  assert.deepEqual(ids(db, { ...tuesday, type: "note" }), []);
  assert.equal(search(db, { ...tuesday, zone: "utc" }).total, 3);
});

test("local date bounds include both DST transitions in the computer time zone", t => {
  const prev = process.env.TZ;
  process.env.TZ = "America/New_York";
  t.after(() => { if (prev === undefined) delete process.env.TZ; else process.env.TZ = prev; });
  const db = new Store(":memory:");
  t.after(() => db.close());
  t.mock.timers.enable({ apis: ["Date"], now: 1 });
  const sessionId = start(db, "Calendar");
  for (const [date, begin, end] of [
    ["2026-03-08", "2026-03-08T05:00:00Z", "2026-03-09T04:00:00Z"],
    ["2026-11-01", "2026-11-01T04:00:00Z", "2026-11-02T05:00:00Z"],
  ]) {
    const idsAtEdges = [];
    for (const time of [Date.parse(begin) - 1, Date.parse(begin), Date.parse(end) - 1, Date.parse(end)]) {
      t.mock.timers.setTime(time);
      idsAtEdges.push(add(db, sessionId, date));
    }
    assert.deepEqual(ids(db, { from: date, to: date, zone: "local" }), idsAtEdges.slice(1, 3).reverse());
  }
});

test("cursor pages have no holes or overlaps at tied timestamps, reject changed filters and reset after writes", t => {
  t.mock.timers.enable({ apis: ["Date"], now: 1000 });
  const db = new Store(":memory:");
  t.after(() => db.close());
  const sessionId = start(db, "Ties");
  const expected = Array.from({ length: 110 }, () => add(db, sessionId, "Duplicate body")).sort().reverse();
  for (const pageSize of [10, 20, 50, 100]) {
    let cursor = null;
    const actual = [];
    do {
      const page = search(db, { pageSize, cursor });
      assert.equal(page.total, 110);
      actual.push(...page.hits.map(h => h.id));
      cursor = page.next;
    } while (cursor);
    assert.deepEqual(actual, expected);
  }
  const cursor = search(db).next;
  assert.throws(() => search(db, { cursor, search: "z" }), /filters changed/);
  assert.throws(() => search(db, { cursor: { ...cursor, at: "bad" } }), /filters changed/);
  assert.throws(() => search(db, { from: "2026-02-30" }), /valid search date/);
  assert.throws(() => search(db, { from: "2026-05-01", to: "2026-04-01" }), /end date/);
  add(db, sessionId, "Another note");
  const page = search(db, { cursor });
  assert.deepEqual([page.page, page.total, page.reset], [1,111,true]);
  assert.deepEqual(page.hits, search(db).hits);
});

test("v10 migration backfills captions and revisions, skips drafts, and a missing or emptied index can be rebuilt", t => {
  const path = profile(t);
  let db = new Store(path);
  const sessionId = start(db, "Snip");
  const id = randomUUID(), imageId = randomUUID();
  const bytes = Buffer.from([12,34]);
  db.addNote({ sessionId, id, imageId, body: "Earlier wording" }, {
    id: imageId, bytes, thumbnail: bytes, mime: "image/png", width: 1, height: 1, sha256: "fixture",
  });
  db.editNote({ id, expectedUpdatedAt: db.note(id).updatedAt, body: "Later wording" });
  db.saveDraft({ sessionId, expectedRevision: 0, body: "unsubmitted marker" });
  db.close();
  const old = new DatabaseSync(path);
  old.exec("DROP TABLE archive_fts; PRAGMA user_version=10"); old.close();
  db = new Store(path);
  assert.ok(existsSync(db.upgradeCopyPath));
  const query = { type: "caption", search: "wording" };
  const expected = search(db, query);
  assert.deepEqual(expected.hits[0].events.map(e => e.body), ["Later wording", "Earlier wording"]);
  assert.deepEqual(ids(db, { search: "unsubmitted" }), []);
  const raw = new DatabaseSync(path);
  raw.exec("DELETE FROM archive_fts");
  assert.deepEqual(ids(db, query), []);
  for (let i = 0; i < 2; i++) { db.rebuildSearch(); assert.deepEqual(search(db, query), expected); }
  db.close(); raw.exec("DROP TABLE archive_fts"); raw.close();
  db = new Store(path);
  try {
    assert.equal(db.upgradeCopyPath, null);
    assert.deepEqual(search(db, query), expected);
    assert.deepEqual(Buffer.from(db.noteImage(imageId, false).bytes), bytes);
    assert.deepEqual(ids(db, { search: "unsubmitted" }), []);
  } finally { db.close(); }
});

test("failed index writes roll back recording changes and failed v10 backfill leaves a restorable database", t => {
  const path = profile(t);
  let db = new Store(path);
  const sessionId = start(db, "Recovery");
  const id = add(db, sessionId, "Before");
  const edit = { id, body: "After", expectedUpdatedAt: db.note(id).updatedAt };
  const original = DatabaseSync.prototype.prepare;
  const prepare = t.mock.method(DatabaseSync.prototype, "prepare", function(sql) {
    if (sql.startsWith("INSERT INTO archive_fts")) throw new Error("index write failed");
    return original.call(this, sql);
  });
  assert.throws(() => db.editNote(edit), /index write failed/);
  prepare.mock.restore();
  db.close();
  db = new Store(path);
  assert.deepEqual(ids(db, { search: "After" }), []);
  assert.deepEqual(db.note(id).versions.map(v => v.body), ["Before"]);
  db.editNote(edit);
  assert.deepEqual(ids(db, { search: "After" }), [id]);
  db.close();
  const raw = new DatabaseSync(path);
  raw.exec("DROP TABLE archive_fts; PRAGMA user_version=10");
  const exec = DatabaseSync.prototype.exec;
  const injected = t.mock.method(DatabaseSync.prototype, "exec", function(sql) {
    if (sql.startsWith("INSERT INTO archive_fts")) throw new Error("backfill failed");
    return exec.call(this, sql);
  });
  assert.throws(() => new Store(path), /verified pre-upgrade copy[\s\S]*backfill failed/i);
  injected.mock.restore();
  assert.equal(raw.prepare("PRAGMA user_version").get().user_version, 10); raw.close();
  const copy = new DatabaseSync(path + ".before-v10-upgrade.sqlite");
  assert.equal(copy.prepare("SELECT body FROM notes WHERE id=?").get(id).body, "After"); copy.close();
  db = new Store(path);
  try { assert.deepEqual(ids(db, { search: "After" }), [id]); } finally { db.close(); }
});
