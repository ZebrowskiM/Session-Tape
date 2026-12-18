const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { mkdtempSync, readFileSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const sharp = require("sharp");
const { prepareImage } = require("../dist/note-image.js");
const { Store } = require("../dist/store.js");

const example = path => readFileSync(join(__dirname, "../examples/backup-v1", path));
const reference = JSON.parse(example("manifest.json"));
const archiveScope = { kind: "archive" };
const only = sessionId => ({ kind: "session", sessionId });

function capture(store, scope, onMember) {
  const files = new Map();
  const manifest = store.backupSnapshot(scope, (path, bytes) => {
    assert.ok(!files.has(path), "duplicate member: " + path);
    files.set(path, Buffer.from(bytes));
    onMember?.(path);
  });
  assert.deepEqual([...files.keys()].sort(), manifest.members.map(member => member.path).sort());
  for (const { path, byteLength, sha256 } of manifest.members) {
    const bytes = files.get(path);
    assert.equal(bytes.length, byteLength);
    assert.equal(crypto.createHash("sha256").update(bytes).digest("hex"), sha256);
  }
  return { files, manifest };
}

function database(t, withWriter = false) {
  const dir = mkdtempSync(join(tmpdir(), "st-backup-"));
  const path = join(dir, "archive.sqlite");
  const store = new Store(path);
  const raw = new DatabaseSync(path);
  const writer = withWriter ? new Store(path) : null;
  t.after(() => { writer?.close(); raw.close(); store.close(); rmSync(dir, { recursive: true, force: true }); });
  return { store, raw, writer };
}

function start(store, title) {
  store.start(title);
  return store.snapshot("").active.id;
}

function attach(store, sessionId, image, body) {
  const id = crypto.randomUUID();
  store.addNote({ sessionId, id, body, imageId: image.id }, image);
  return id;
}

test("the store reproduces both worked v1 session files, the original PNG and the manifest byte digests", t => {
  const csv = JSON.parse(example("sessions/1.json"));
  const open = JSON.parse(example("sessions/2.json"));
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(csv.session.startedAt) });
  t.mock.method(Date.prototype, "getTimezoneOffset", () => 240);
  const store = new Store(":memory:", () => Date.now());
  t.after(() => store.close());
  const ids = [csv.session.id, open.session.id];
  t.mock.method(crypto, "randomUUID", () => ids.shift(), { times: 2 });
  store.start(csv.session.title);
  const bytes = example(reference.members[2].path);
  for (const event of csv.events.filter(e => e.kind === "note.added")) {
    t.mock.timers.setTime(Date.parse(event.occurredAt));
    const { noteId: id, body, imageId } = event.payload;
    const image = imageId && { ...csv.attachments[0], bytes, thumbnail: bytes };
    store.addNote({ sessionId: csv.session.id, id, body, imageId }, image);
  }
  t.mock.timers.setTime(Date.parse(csv.session.finishedAt));
  store.finish(csv.session.id);
  const correction = csv.events.at(-1);
  t.mock.timers.setTime(Date.parse(correction.occurredAt));
  store.editNote({ id: correction.payload.noteId, body: correction.payload.body,
    expectedUpdatedAt: csv.notes[0].createdAt, reason: correction.payload.amendment.reason });
  t.mock.timers.setTime(Date.parse(open.session.startedAt));
  store.start(open.session.title);
  store.saveDraft({ sessionId: open.session.id, expectedRevision: 0, body: open.draft.body });
  t.mock.timers.setTime(Date.parse(open.checkpoint.observedAt));
  store.checkpoint("heartbeat");

  const full = capture(store, archiveScope);
  assert.deepEqual(full.manifest, reference);
  for (const { path } of reference.members) assert.deepEqual(full.files.get(path), example(path), path);
  for (const [index, record] of [csv, open].entries()) {
    const single = capture(store, only(record.session.id));
    assert.deepEqual(single.manifest.scope, only(record.session.id));
    assert.deepEqual(single.files.get("sessions/1.json"), full.files.get(reference.members[index].path));
    assert.deepEqual(single.manifest.members.map(m => m.path),
      index === 0 ? ["sessions/1.json", reference.members[2].path] : ["sessions/1.json"]);
  }
});

for (const kind of ["archive", "session"]) {
  test(kind + " scope keeps a single snapshot while a second WAL connection commits", async t => {
    const { store: reader, writer } = database(t, true);
    const id = start(writer, "Concurrent handoff");
    const png = await prepareImage(example(reference.members[2].path));
    const caption = attach(writer, id, png, "Original");
    writer.saveDraft({ sessionId: id, expectedRevision: 0, body: "Draft at capture" });
    const scope = kind === "archive" ? archiveScope : only(id);
    const before = capture(reader, scope);
    const jpeg = await prepareImage(await sharp(png.bytes).jpeg().toBuffer());
    let committed = false;
    const during = capture(reader, scope, path => {
      if (committed || !path.startsWith("media/")) return;
      writer.editNote({ id: caption, expectedUpdatedAt: writer.note(caption).updatedAt, body: "Corrected" });
      attach(writer, id, jpeg, "");
      writer.saveDraft({ sessionId: id, expectedRevision: 1, body: "" });
      writer.changePhase({ sessionId: id, expectedSequence: 1, phase: "paused" });
      committed = true;
    });
    assert.ok(committed);
    assert.deepEqual(during, before);

    const after = capture(reader, scope);
    const record = JSON.parse(after.files.get("sessions/1.json"));
    assert.deepEqual(record.notes.map(n => n.body).sort(), ["", "Corrected"]);
    assert.equal(record.noteVersions[0].body, "Original");
    assert.deepEqual(record.draft, { revision: 2, body: "" });
    assert.equal(record.checkpoint.phaseSequence, record.events.at(-1).sequence);
    assert.equal(record.events.at(-1).kind, "session.paused");
    assert.deepEqual(after.files.get("media/" + jpeg.sha256 + ".jpg"), jpeg.bytes);
  });
}

test("an empty archive and invalid or missing selections never stage a member", t => {
  const store = new Store(":memory:");
  t.after(() => store.close());
  assert.deepEqual(capture(store, archiveScope).manifest.members, []);
  start(store, "Exists");
  const unexpected = () => assert.fail("unexpected member");
  assert.throws(() => store.backupSnapshot(only(crypto.randomUUID()), unexpected), /unavailable/);
  assert.throws(() => store.backupSnapshot(only(""), unexpected), /invalid ID/);
  assert.throws(() => store.backupSnapshot({ kind: "archive", sessionId: crypto.randomUUID() }, unexpected), /Choose an archive/);
  assert.throws(() => store.backupSnapshot({ kind: "other" }, unexpected), /Choose an archive/);
});

test("a session backup keeps entries beyond the timeline page size and orders notes by ID", t => {
  const store = new Store(":memory:");
  t.after(() => store.close());
  const sessionId = start(store, "Long investigation");
  const ids = Array.from({ length: 105 }, () => crypto.randomUUID()).sort();
  for (const id of [...ids].reverse()) store.addNote({ sessionId, id, body: "Reviewed " + id });
  const record = JSON.parse(capture(store, only(sessionId)).files.get("sessions/1.json"));
  assert.deepEqual(record.notes.map(n => n.id), ids);
  assert.deepEqual(record.events.slice(1).map(e => e.id), [...ids].reverse());
  assert.equal(record.events.at(-1).sequence, 106);
  assert.equal(record.draft, null);
});

test("identical image bytes share a member, and a damaged duplicate or missing reference aborts the snapshot", async t => {
  const { store, raw } = database(t);
  const png = await prepareImage(example(reference.members[2].path));
  const first = start(store, "First");
  attach(store, first, png, "First caption");
  store.finish(first);
  const second = start(store, "Second");
  const copy = { ...png, id: crypto.randomUUID() };
  attach(store, second, copy, "Second caption");
  const snapshot = capture(store, archiveScope);
  assert.equal(snapshot.files.size, 3);
  const [firstMember, duplicate] = snapshot.manifest.members.filter(m => m.sessionId)
    .map(m => JSON.parse(snapshot.files.get(m.path)));
  const repeated = duplicate.attachments[0];
  assert.deepEqual([firstMember.attachments[0].id, repeated.id].sort(), [png.id, copy.id].sort());

  raw.prepare("UPDATE note_images SET bytes = ? WHERE id = ?").run(Buffer.from("damaged"), repeated.id);
  assert.throws(() => capture(store, archiveScope), /SHA-256/);
  assert.deepEqual(capture(store, only(firstMember.session.id)).files.get("media/" + png.sha256 + ".png"), png.bytes);
  raw.prepare("DELETE FROM note_images WHERE id = ?").run(repeated.id);
  assert.throws(() => capture(store, only(duplicate.session.id)), /saved image is missing/);
});

test("large revision IDs, reconstructed clocks and pre-amendment payloads survive without report normalization", t => {
  const { store, raw } = database(t);
  const id = start(store, "Legacy");
  const note = crypto.randomUUID();
  store.addNote({ sessionId: id, id: note, body: "one" });
  store.finish(id);
  store.editNote({ id: note, expectedUpdatedAt: store.note(note).updatedAt, body: "two" });
  store.editNote({ id: note, expectedUpdatedAt: store.note(note).updatedAt, body: "three" });
  const late = crypto.randomUUID();
  store.addLateNote({ sessionId: id, id: late, body: "After handoff" });
  raw.exec("UPDATE note_versions SET id = 10000000000000001 WHERE id = 2; UPDATE note_versions SET id = 2 WHERE id = 1");
  raw.prepare(`UPDATE session_events SET sequence_source = 'reconstructed', utc_offset_minutes = NULL,
    elapsed_ms = NULL, phase = NULL, payload = json_remove(payload, '$.amendment') WHERE sequence = 4`).run();

  assert.throws(() => store.backupSnapshot(only(id), () => { throw Error("staging failed"); }), /staging failed/);
  const record = JSON.parse(capture(store, only(id)).files.get("sessions/1.json"));
  assert.deepEqual(record.noteVersions.map(v => [v.id, v.body]), [["2", "one"], ["10000000000000001", "two"]]);
  const original = record.events[3];
  assert.deepEqual(original, store.sessionEvents({ sessionId: id }).events[3]);
  assert.deepEqual(original.payload, { noteId: note, body: "two" });
  assert.equal(record.events.at(-1).id, late);
  assert.deepEqual(record.notes.map(n => n.id), [note]);
});
