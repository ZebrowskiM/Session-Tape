const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash, randomUUID } = require("node:crypto");
const { mkdtempSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const sharp = require("sharp");
const { prepareImage } = require("../dist/note-image.js");
const { Store } = require("../dist/store.js");

function profile(t) {
  const dir = mkdtempSync(join(tmpdir(), "session-tape-media-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, "archive.sqlite");
}

function sampleImage() {
  return sharp({ create: { width: 200, height: 100, channels: 3, background: "#ffdd11" } });
}

test("import keeps annotated pixels, applies JPEG orientation, and strips metadata", async () => {
  const png = await sampleImage().png().toBuffer();
  const clean = await prepareImage(png);
  assert.deepEqual(await sharp(clean.bytes).raw().toBuffer(), await sharp(png).raw().toBuffer());
  const jpeg = await sampleImage().withMetadata({ orientation: 6 }).jpeg().toBuffer();
  const rotated = await prepareImage(jpeg);
  assert.deepEqual([rotated.width, rotated.height, rotated.mime], [100, 200, "image/jpeg"]);
  const meta = await sharp(rotated.bytes).metadata();
  assert.equal(meta.exif, undefined);
  assert.equal(meta.orientation, undefined);
  assert.equal(rotated.sha256, createHash("sha256").update(rotated.bytes).digest("hex"));
  assert.equal((await sharp(rotated.thumbnail).metadata()).format, "png");
});

test("image import rejects unsupported, truncated, oversized and excessive-pixel input", async () => {
  const png = await sampleImage().png().toBuffer();
  await assert.rejects(prepareImage(Buffer.from("<svg/>")), /PNG and JPEG/);
  await assert.rejects(prepareImage(png.subarray(0, 24)), /valid PNG/);
  await assert.rejects(prepareImage(Buffer.alloc(20 * 1024 * 1024 + 1)), /20 MiB/);
  const large = await sharp({ create: { width: 8001, height: 4000, channels: 3, background: "white" } }).png().toBuffer();
  await assert.rejects(prepareImage(large), /32 megapixels/);
});

test("an image-only note, caption history, event phase and original bytes survive reopening and retries", async t => {
  const path = profile(t);
  const image = await prepareImage(await sampleImage().png().toBuffer());
  let db = new Store(path);
  try {
    db.start("Code review");
    const active = db.snapshot("").active;
    db.changePhase({ sessionId: active.id, expectedSequence: active.phaseSequence, phase: "paused" });
    const note = { id: randomUUID(), sessionId: active.id, body: "", imageId: image.id };
    assert.throws(() => db.addNote(note), /Attach the image again/);
    db.addNote(note, image);
    db.addNote(note);
    db.close();
    db = new Store(path);
    const original = db.snapshot("").notes[0];
    assert.equal(original.imageId, image.id);
    db.editNote({ id: note.id, expectedUpdatedAt: original.updatedAt, body: "Highlighted line" });
    const found = db.snapshot("Highlighted").notes[0];
    assert.equal(found.imageId, image.id);
    assert.equal(found.createdAt, original.createdAt);
    assert.deepEqual(found.versions.map(v => v.body), ["Highlighted line", ""]);
    const adds = db.sessionEvents({ sessionId: active.id }).events.filter(e => e.kind === "note.added");
    assert.equal(adds.length, 1);
    assert.deepEqual([adds[0].payload.imageId, adds[0].phase, adds[0].occurredAt], [image.id, "paused", original.createdAt]);
    assert.deepEqual(Buffer.from(db.noteImage(image.id, false).bytes), image.bytes);
    assert.deepEqual(Buffer.from(db.noteImage(image.id, true).bytes), image.thumbnail);
    assert.throws(() => db.addNote({ ...note, imageId: randomUUID() }, image), /different entry/);
    db.editNote({ id: note.id, expectedUpdatedAt: found.updatedAt, body: "" });
    assert.equal(db.snapshot("").notes[0].body, "");
  } finally { db.close(); }
});

test("a failed event insert rolls back the note and both image sizes together", async t => {
  const path = profile(t);
  const db = new Store(path);
  const raw = new DatabaseSync(path);
  try {
    db.start("Rollback");
    const image = await prepareImage(await sampleImage().png().toBuffer());
    const note = { id: randomUUID(), sessionId: db.snapshot("").active.id, body: "Line 7", imageId: image.id };
    raw.exec(`CREATE TRIGGER reject_note BEFORE INSERT ON session_events WHEN NEW.kind='note.added'
      BEGIN SELECT RAISE(ABORT,'storage failure'); END;`);
    assert.throws(() => db.addNote(note, image), /storage failure/);
    assert.equal(db.noteImage(image.id, false), undefined);
    assert.equal(db.snapshot("").notes.length, 0);
    raw.exec("DROP TRIGGER reject_note");
    db.addNote(note, image);
    assert.equal(db.snapshot("").notes.length, 1);
  } finally { raw.close(); db.close(); }
});

test("v6 notes migrate intact and the verified v6 copy stays readable", t => {
  const path = profile(t);
  let db = new Store(path);
  db.start("Existing archive");
  const note = { id: randomUUID(), sessionId: db.snapshot("").active.id, body: "Old note" };
  db.addNote(note);
  db.close();
  const old = new DatabaseSync(path);
  old.exec("DROP TABLE note_drafts; DROP INDEX session_sleep_gaps; DROP TABLE session_checkpoints; DROP TABLE note_images; PRAGMA user_version=6");
  old.close();
  db = new Store(path);
  try {
    const migrated = db.snapshot("").notes[0];
    assert.deepEqual([migrated.id, migrated.imageId, migrated.body], [note.id, null, note.body]);
    const copy = new DatabaseSync(db.upgradeCopyPath, { readOnly: true });
    try {
      assert.equal(copy.prepare("PRAGMA user_version").get().user_version, 6);
      assert.equal(copy.prepare("SELECT body FROM notes").get().body, note.body);
    } finally { copy.close(); }
  } finally { db.close(); }
});

test("archive pages cover all matches beyond 100 notes and respect exact boundaries", t => {
  const db = new Store(profile(t));
  try {
    db.start("Review");
    const sessionId = db.snapshot("").active.id;
    const query = { search: "Line", page: 1, pageSize: 10 };
    for (let n = 1; n <= 100; n++) db.addNote({ id: randomUUID(), sessionId, body: "Line " + n });
    assert.deepEqual(db.snapshot(query).archivePage.pages, 10);
    for (let n = 101; n <= 103; n++) db.addNote({ id: randomUUID(), sessionId, body: "Line " + n });
    const all = db.snapshot(query);
    assert.deepEqual([all.archivePage.total, all.archivePage.pages, all.notes[0].body], [103, 11, "Line 103"]);
    const last = db.snapshot({ ...query, page: 999 });
    assert.equal(last.archivePage.page, 11);
    assert.deepEqual(last.notes.map(n => n.body), ["Line 3", "Line 2", "Line 1"]);
    for (const pageSize of [10, 20, 50, 100]) {
      assert.equal(db.snapshot({ ...query, pageSize }).notes.length, pageSize);
    }
    const empty = db.snapshot({ ...query, search: "absent", page: 3 });
    assert.deepEqual([empty.notes.length, empty.archivePage.page, empty.archivePage.total], [0, 1, 0]);
    assert.throws(() => db.snapshot({ ...query, page: 0 }), /Invalid archive page/);
    assert.throws(() => db.snapshot({ ...query, pageSize: 200 }), /Invalid archive page/);
  } finally { db.close(); }
});

test("the session filter scopes both text search and page counts to a recording ID", t => {
  const db = new Store(profile(t));
  try {
    const sessions = [];
    for (const count of [12, 3]) {
      db.start("Same title");
      const sessionId = db.snapshot("").active.id;
      sessions.push(sessionId);
      for (let n = 1; n <= count; n++) db.addNote({ id: randomUUID(), sessionId, body: "Line " + n });
      db.finish(sessionId);
    }
    const query = { search: "line", page: 1, pageSize: 10 };
    const all = db.snapshot(query);
    assert.equal(all.archivePage.total, 15);
    assert.deepEqual(all.archivePage.sessions.map(s => s.id), sessions.toReversed());
    const selected = db.snapshot({ ...query, sessionId: sessions[0], page: 2 });
    assert.deepEqual([selected.archivePage.total, selected.archivePage.pages], [12, 2]);
    assert.deepEqual(selected.notes.map(n => [n.sessionId, n.body]), [[sessions[0], "Line 2"], [sessions[0], "Line 1"]]);
    assert.equal(db.snapshot({ ...query, search: "line 12", sessionId: sessions[1] }).archivePage.total, 0);
    assert.equal(db.snapshot({ ...query, search: "line 12", sessionId: null }).archivePage.total, 1);
  } finally { db.close(); }
});

test("a historical caption on a filtered second page restores with its image after restart", async t => {
  const path = profile(t);
  const image = await prepareImage(await sampleImage().png().toBuffer());
  let db = new Store(path);
  try {
    db.start("Review");
    const sessionId = db.snapshot("").active.id;
    const note = { id: randomUUID(), sessionId, body: "ΟΣΛΟ original", imageId: image.id };
    db.addNote(note, image);
    db.editNote({ id: note.id, expectedUpdatedAt: db.note(note.id).updatedAt, body: "ΟΣΛΟ revised" });
    db.editNote({ id: note.id, expectedUpdatedAt: db.note(note.id).updatedAt, body: "" });
    for (let i = 0; i < 10; i++) db.addNote({ id: randomUUID(), sessionId, body: "ΟΣΛΟ " + i });
    db.finish(sessionId);
    db.start("Review");
    db.addNote({ id: randomUUID(), sessionId: db.snapshot("").active.id, body: "ΟΣΛΟ outside" });

    const query = { search: "ος", sessionId, pageSize: 10, page: 2 };
    const page = db.snapshot(query);
    assert.equal(page.archivePage.total, 11);
    assert.equal(page.archivePage.pages, 2);
    assert.deepEqual(page.notes.map(n => n.id), [note.id]);
    const hit = page.notes[0];
    assert.equal(hit.body, "");
    assert.equal(hit.imageId, image.id);
    assert.deepEqual(hit.versions.filter(v => v.matchesSearch).map(v => v.body),
      ["ΟΣΛΟ revised", "ΟΣΛΟ original"]);
    assert.equal(db.snapshot({ ...query, sessionId: null }).archivePage.total, 12);
    db.editNote({ id: hit.id, expectedUpdatedAt: hit.updatedAt, body: hit.versions[2].body });

    db.close();
    db = new Store(path);
    const restored = db.note(note.id);
    assert.deepEqual(restored.versions.map(v => v.body), ["ΟΣΛΟ original", "", "ΟΣΛΟ revised", "ΟΣΛΟ original"]);
    assert.equal(restored.imageId, image.id);
    assert.deepEqual(Buffer.from(db.noteImage(restored.imageId, false).bytes), image.bytes);
    db.addNote(note);
    assert.equal(db.snapshot(query).archivePage.total, 11);
  } finally { db.close(); }
});
