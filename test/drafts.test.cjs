const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { mkdtempSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { Store } = require("../dist/store.js");

function profile(t) {
  const dir = mkdtempSync(join(tmpdir(), "session-tape-draft-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, "session-tape.sqlite");
}

test("draft text survives reopening without entering saved notes or the event log", t => {
  const path = profile(t);
  let db = new Store(path);
  try {
    db.start("Review");
    const sessionId = db.snapshot("").active.id;
    const body = "  Keep both flagged rows.\n";
    assert.deepEqual(db.readDraft(sessionId), { sessionId, revision: 0, body: "" });
    const saved = db.saveDraft({ sessionId, expectedRevision: 0, body });
    db.close();
    db = new Store(path);
    assert.deepEqual(db.readDraft(sessionId), { sessionId, revision: 1, body });
    assert.deepEqual(db.saveDraft({ sessionId, expectedRevision: 0, body }), saved);
    assert.equal(db.snapshot("").notes.length, 0);
    assert.deepEqual(db.sessionEvents({ sessionId }).events.map(e => e.kind), ["session.started"]);
  } finally { db.close(); }
});

test("two editors cannot overwrite newer text or revive cleared and submitted drafts", t => {
  const path = profile(t);
  const archive = new Store(path);
  const panel = new Store(path);
  try {
    archive.start("Review");
    const sessionId = archive.snapshot("").active.id;
    const first = archive.saveDraft({ sessionId, expectedRevision: 0, body: "Original" });
    assert.deepEqual(panel.readDraft(sessionId), first);
    const cleared = panel.saveDraft({ sessionId, expectedRevision: first.revision, body: "" });
    assert.throws(() => archive.saveDraft({ sessionId, expectedRevision: first.revision, body: "Late edit" }), /draft changed/i);
    const ready = archive.saveDraft({ sessionId, expectedRevision: cleared.revision, body: "Reviewed" });
    const note = { id: randomUUID(), sessionId, body: "Reviewed", draftRevision: ready.revision };
    assert.throws(() => panel.addNote({ ...note, draftRevision: cleared.revision }), /draft changed/i);
    assert.equal(panel.snapshot("").notes.length, 0);
    archive.addNote(note);
    const empty = panel.readDraft(sessionId);
    assert.deepEqual(empty, { sessionId, revision: ready.revision + 1, body: "" });
    assert.throws(() => panel.saveDraft({ sessionId, expectedRevision: ready.revision, body: "Late edit" }), /draft changed/i);
    const next = panel.saveDraft({ sessionId, expectedRevision: empty.revision, body: "Second note" });
    archive.addNote(note);
    assert.deepEqual(archive.readDraft(sessionId), next);
    assert.deepEqual(archive.snapshot("").notes.map(n => n.body), ["Reviewed"]);
    assert.throws(() => archive.finish(sessionId), /save or clear/i);
    panel.saveDraft({ sessionId, expectedRevision: next.revision, body: "" });
    archive.finish(sessionId);
    assert.throws(() => panel.saveDraft({ sessionId, expectedRevision: 0, body: "Late" }), /closed/i);
  } finally { panel.close(); archive.close(); }
});

test("a failed note submission rolls back its draft clear", t => {
  const db = new Store(profile(t));
  try {
    db.start("Review");
    const sessionId = db.snapshot("").active.id;
    const saved = db.saveDraft({ sessionId, expectedRevision: 0, body: "Keep my caption" });
    const note = { id: randomUUID(), sessionId, body: saved.body, draftRevision: saved.revision };
    assert.throws(() => db.addNote({ ...note, imageId: randomUUID() }), /attach the image again/i);
    assert.deepEqual(db.readDraft(sessionId), saved);
    assert.equal(db.snapshot("").notes.length, 0);
    db.addNote(note);
    assert.equal(db.readDraft(sessionId).body, "");
  } finally { db.close(); }
});

test("failed or invalid writes preserve the last saved draft and can be retried", t => {
  const path = profile(t);
  const db = new Store(path);
  const raw = new DatabaseSync(path);
  try {
    db.start("Review");
    const sessionId = db.snapshot("").active.id;
    const saved = db.saveDraft({ sessionId, expectedRevision: 0, body: "First" });
    const edit = { sessionId, expectedRevision: saved.revision, body: "Second" };
    for (const invalid of [{ body: "x".repeat(16001) }, { body: 12 }, { expectedRevision: -1 }, { sessionId: randomUUID() }]) {
      assert.throws(() => db.saveDraft({ ...edit, ...invalid }));
    }
    raw.exec(`CREATE TRIGGER reject_draft BEFORE UPDATE ON note_drafts
      BEGIN SELECT RAISE(ABORT, 'write failed'); END;`);
    assert.throws(() => db.saveDraft(edit), /write failed/);
    assert.deepEqual(db.readDraft(sessionId), saved);
    raw.exec("DROP TRIGGER reject_draft");
    assert.deepEqual(db.saveDraft(edit), { sessionId, revision: 2, body: "Second" });
  } finally { raw.close(); db.close(); }
});

test("upgrading a v9 archive preserves the note and makes a readable v9 recovery copy", t => {
  const path = profile(t);
  const seed = new Store(path);
  seed.start("Earlier session");
  const sessionId = seed.snapshot("").active.id;
  seed.addNote({ id: randomUUID(), sessionId, body: "Existing note" });
  seed.close();
  const previous = new DatabaseSync(path);
  try { previous.exec("DROP TABLE note_drafts; PRAGMA user_version = 9"); } finally { previous.close(); }

  const upgraded = new Store(path);
  try {
    assert.equal(upgraded.upgradeCopyPath, path + ".before-v9-upgrade.sqlite");
    const copy = new DatabaseSync(upgraded.upgradeCopyPath, { readOnly: true });
    try {
      assert.equal(copy.prepare("PRAGMA user_version").get().user_version, 9);
      assert.equal(copy.prepare("SELECT body FROM notes").get().body, "Existing note");
      assert.equal(copy.prepare("SELECT name FROM sqlite_schema WHERE name='note_drafts'").get(), undefined);
    } finally { copy.close(); }
    assert.equal(upgraded.snapshot("").notes[0].body, "Existing note");
    assert.deepEqual(upgraded.readDraft(sessionId), { sessionId, body: "", revision: 0 });
  } finally { upgraded.close(); }
});

test("save and finish rolls the note, draft, break and session end back together on failure", t => {
  const path = profile(t);
  const db = new Store(path);
  const raw = new DatabaseSync(path);
  try {
    db.start("Review");
    const sessionId = db.snapshot("").active.id;
    db.startBreak({ sessionId, expectedSequence: 1, minutes: 5 });
    const draft = db.saveDraft({ sessionId, expectedRevision: 0, body: "Both rows checked" });
    const choice = { sessionId, expectedRevision: draft.revision, action: "save" };
    raw.exec(`CREATE TRIGGER fail_finish BEFORE INSERT ON session_events WHEN NEW.kind = 'session.finished'
      BEGIN SELECT RAISE(ABORT, 'finish failed'); END;`);
    assert.throws(() => db.finish(choice), /finish failed/);
    assert.equal(db.snapshot("").active.phase, "break");
    assert.deepEqual(db.snapshot("").notes, []);
    assert.deepEqual(db.readDraft(sessionId), draft);
    assert.deepEqual(db.sessionEvents({ sessionId }).events.map(e => e.kind), ["session.started", "break.started"]);
    raw.exec("DROP TRIGGER fail_finish");
    db.finish(choice);
    assert.equal(db.snapshot("").active, null);
    assert.deepEqual(db.snapshot("").notes.map(n => n.body), [draft.body]);
    assert.deepEqual(db.sessionEvents({ sessionId }).events.map(e => e.kind),
      ["session.started", "break.started", "note.added", "break.ended", "session.finished"]);
    assert.throws(() => db.finish(choice), /closed/);
    assert.equal(db.snapshot("").notes.length, 1);
  } finally { raw.close(); db.close(); }
});

test("finish only acts on the reviewed revision and discard creates no note or draft history", t => {
  const db = new Store(profile(t));
  try {
    db.start("Review");
    const sessionId = db.snapshot("").active.id;
    const draft = db.saveDraft({ sessionId, expectedRevision: 0, body: "Updated elsewhere" });
    for (const action of ["save", "discard", "empty"]) {
      assert.throws(() => db.finish({ sessionId, expectedRevision: 0, action }), /draft changed/i);
    }
    for (const choice of [{ action: "empty" }, { action: "unexpected" }, { action: "save", imageId: randomUUID() }]) {
      assert.throws(() => db.finish({ sessionId, expectedRevision: draft.revision, ...choice }));
      assert.deepEqual(db.readDraft(sessionId), draft);
    }
    db.finish({ sessionId, expectedRevision: draft.revision, action: "discard" });
    assert.equal(db.snapshot("").active, null);
    assert.deepEqual(db.snapshot("").notes, []);
    assert.deepEqual(db.sessionEvents({ sessionId }).events.map(e => e.kind), ["session.started", "session.finished"]);
    assert.throws(() => db.saveDraft({ sessionId, expectedRevision: draft.revision, body: "Late save" }), /closed/);
  } finally { db.close(); }
});

test("retrying an edited, restored note leaves the next shared draft intact", t => {
  const path = profile(t);
  let db = new Store(path);
  try {
    db.start("Reviewed handoff");
    const sessionId = db.snapshot("").active.id;
    const original = { id: randomUUID(), sessionId, body: "Two flagged rows", draftRevision: 0 };
    db.addNote(original);
    db.editNote({ id: original.id, expectedUpdatedAt: db.note(original.id).updatedAt, body: "Retained both rows" });
    const next = db.saveDraft({ sessionId, expectedRevision: 1, body: "Check the blank field next" });
    db.addNote(original);
    assert.deepEqual(db.readDraft(sessionId), next);
    assert.throws(() => db.addNote({ ...original, body: "Retained both rows" }), /different entry/);
    const hit = db.snapshot({ search: "flagged", sessionId, page: 1, pageSize: 10 }).notes[0];
    db.editNote({ id: hit.id, expectedUpdatedAt: hit.updatedAt, body: hit.versions[1].body });
    db.close();
    db = new Store(path);
    db.addNote(original);
    assert.deepEqual(db.readDraft(sessionId), next);
    assert.deepEqual(db.note(original.id).versions.map(v => v.body),
      ["Two flagged rows", "Retained both rows", "Two flagged rows"]);
    assert.equal(db.sessionEvents({ sessionId }).events.filter(e => e.kind === "note.added").length, 1);
  } finally { db.close(); }
});
