const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash, randomUUID } = require("node:crypto");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs/promises");
const { join } = require("node:path");
const { tmpdir } = require("node:os");
const { Uint8ArrayReader, Uint8ArrayWriter, ZipWriter } = require("@zip.js/zip.js");
const sharp = require("sharp");
const { stageBackup } = require("../dist/backup-stage.js");
const { saveBackup } = require("../dist/backup-zip.js");
const { Store, InputError } = require("../dist/store.js");
const { prepareImage } = require("../dist/note-image.js");

const example = join(__dirname, "../examples/backup-v1");
const reference = require("../examples/backup-v1/manifest.json");
const csv = require("../examples/backup-v1/sessions/1.json");
const open = require("../examples/backup-v1/sessions/2.json");
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const json = value => Buffer.from(JSON.stringify(value));
const first = "sessions/1.json";
const second = "sessions/2.json";
const image = reference.members[2].path;
const root = "manifest.json";

async function fixture(t) {
  const dir = await fs.mkdtemp(join(tmpdir(), "st-stage-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const files = new Map();
  for (const path of [first, second, image, root]) files.set(path, await fs.readFile(join(example, path)));
  return { dir, files, filePath: join(dir, "candidate.zip") };
}

async function zip(files, options = {}) {
  const writer = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false, level: 0 });
  for (const [name, bytes] of files) await writer.add(name, new Uint8ArrayReader(bytes), options[name]);
  return Buffer.from(await writer.close());
}

// Make a new, internally checksummed fixture so tests must reach the reference and image checks.
function replace(files, path, bytes, nextPath = path) {
  const manifest = JSON.parse(files.get(root));
  const member = manifest.members.find(m => m.path === path);
  Object.assign(member, { path: nextPath, byteLength: bytes.length, sha256: hash(bytes) });
  files.delete(path);
  files.set(nextPath, bytes);
  files.set(root, json(manifest));
}

function edit(files, path, change) {
  const data = JSON.parse(files.get(path));
  change(data);
  if (path === root) files.set(root, json(data));
  else replace(files, path, json(data));
}

function replaceImage(files, bytes) {
  replace(files, image, bytes, "media/" + hash(bytes) + ".png");
  edit(files, first, data => { data.attachments[0].sha256 = hash(bytes); });
}

test("stage the exact v1 example without extracting files or keeping the source open", async t => {
  const { files, filePath, dir } = await fixture(t);
  const source = await zip(files);
  await fs.writeFile(filePath, source);
  const staged = await stageBackup(filePath);
  assert.deepEqual(await fs.readFile(filePath), source);
  await fs.unlink(filePath);
  assert.deepEqual(await fs.readdir(dir), []);
  assert.deepEqual(staged.manifest, reference);
  assert.deepEqual(staged.sessions, [csv, open]);
  assert.deepEqual(staged.media.get(image), files.get(image));
});

test("stage writer output for an empty archive, both scopes and a JPEG shared across sessions", async t => {
  const { dir, files, filePath } = await fixture(t);
  const db = new Store(join(dir, "source.sqlite"));
  try {
    async function save(scope) {
      const preview = db.previewBackup(scope);
      await saveBackup(db, { scope, expectedRevision: preview.revision }, async () => ({ canceled: false, filePath }));
      return stageBackup(filePath);
    }
    assert.deepEqual((await save({ kind: "archive" })).sessions, []);
    const jpeg = await prepareImage(await sharp(files.get(image)).jpeg().toBuffer());
    const ids = [];
    for (const title of ["First", "Second"]) {
      db.start(title);
      const sessionId = db.snapshot("").active.id;
      ids.push(sessionId);
      const attachment = { ...jpeg, id: randomUUID() };
      const id = randomUUID();
      db.addNote({ sessionId, id, body: "", imageId: attachment.id }, attachment);
      if (title === "First") {
        db.finish(sessionId);
        db.editNote({ id, body: "Corrected", expectedUpdatedAt: db.note(id).updatedAt });
        db.addLateNote({ id: randomUUID(), sessionId, body: "Reviewed" });
      } else {
        db.saveDraft({ sessionId, expectedRevision: 0, body: "Unfinished" });
      }
    }
    const staged = await save({ kind: "archive" });
    assert.deepEqual(staged.sessions.map(s => s.session.id), [...ids].sort());
    assert.equal(staged.media.size, 1);
    assert.deepEqual(staged.media.get("media/" + jpeg.sha256 + ".jpg"), jpeg.bytes);
    for (const sessionId of ids) {
      const single = await save({ kind: "session", sessionId });
      assert.deepEqual(single.sessions, staged.sessions.filter(s => s.session.id === sessionId));
      assert.deepEqual(single.media, staged.media);
    }
  } finally { db.close(); }
});

test("every rejected backup leaves the destination file, note, image and search results untouched", async t => {
  const { dir, files, filePath } = await fixture(t);
  const path = join(dir, "session-tape.sqlite");
  const db = new Store(path);
  db.start("Local work");
  const sessionId = db.snapshot("").active.id;
  const attachment = await prepareImage(files.get(image));
  const id = randomUUID();
  db.addNote({ sessionId, id, body: "Preserve local evidence", imageId: attachment.id }, attachment);
  db.finish(sessionId);
  db.close();
  const original = await fs.readFile(path);

  async function reject(name, change, expected, options, patch) {
    await t.test(name, async () => {
      const candidate = new Map(files);
      change(candidate);
      const bytes = await zip(candidate, options);
      await fs.writeFile(filePath, patch ? patch(bytes) : bytes);
      await assert.rejects(stageBackup(filePath), error => {
        assert.ok(error instanceof InputError);
        assert.match(error.message, expected);
        return true;
      });
      assert.deepEqual(await fs.readFile(path), original);
      assert.deepEqual((await fs.readdir(dir)).sort(), ["candidate.zip", "session-tape.sqlite"]);
    });
  }
  const manifest = fn => f => edit(f, root, fn);
  const session = fn => f => edit(f, first, fn);
  const unchanged = () => {};
  await reject("unsupported format", manifest(m => m.format = "report"), /format/);
  await reject("unsupported backup version", manifest(m => m.formatVersion++), /version/);
  await reject("unsupported SQLite schema", manifest(m => m.sourceSchemaVersion++), /schema/);
  await reject("unsupported event payload", session(s => s.events[0].payloadVersion++), /payload version/);
  await reject("archive with a session ID", manifest(m => m.scope.sessionId = open.session.id), /scope/);
  await reject("single-session manifest covers a second session",
    manifest(m => m.scope = { kind: "session", sessionId: csv.session.id }), /scope/);
  await reject("unlisted member", f => f.set("sessions/3.json", files.get(second)), /unlisted/);
  await reject("missing member", f => f.delete(image), /Missing/);
  await reject("missing manifest", f => f.delete(root), /manifest/);
  await reject("duplicate manifest entry", manifest(m => m.members[1] = m.members[0]), /duplicated/);
  await reject("unsafe path in manifest", manifest(m => m.members[0].path = "../1.json"), /path/);
  await reject("noncanonical path in ZIP", f => f.set("sessions/01.json", files.get(first)), /path/);
  await reject("non-regular file", unchanged, /regular/, { [first]: { unixMode: 0o120777 } });
  await reject("wrong session ID", session(s => s.session.id = randomUUID()), /identity|Session ID/);
  await reject("unordered sessions", manifest(m => m.members[0].sessionId = m.members[1].sessionId), /numbering/);
  await reject("duplicate event ID across sessions",
    f => edit(f, second, s => s.events[0].id = csv.events[0].id), /Duplicate record/);
  await reject("late note reuses a note ID in another session", f => {
    const shared = randomUUID();
    edit(f, first, s => s.events.push({
      ...s.events[1], id: randomUUID(), sequence: 6, phase: "finished",
      payload: { noteId: shared, body: "Late", amendment: { kind: "late-note" } },
    }));
    edit(f, second, s => {
      s.notes.push({ id: shared, body: "Other", createdAt: s.session.startedAt, updatedAt: null });
      s.events.push({ ...s.events[0], id: randomUUID(), sequence: 2, kind: "note.added",
        payload: { noteId: shared, body: "Other" } });
    });
  }, /Duplicate note/);
  await reject("two open sessions", session(s => {
    s.session.finishedAt = null;
    s.events.length = 3;
    s.notes[0].body = s.noteVersions[0].body;
    s.notes[0].updatedAt = null;
    s.noteVersions = [];
  }), /unfinished session/);
  await reject("stale checkpoint", f => edit(f, second, s => s.checkpoint.phaseSequence++), /wrong phase/);
  await reject("correction points to another session",
    session(s => s.events[4].payload.amendment.originalEventId = open.events[0].id), /correction/);
  await reject("broken event sequence", session(s => s.events[2].sequence++), /sequence/);
  await reject("incorrect byte length", manifest(m => m.members[0].byteLength++), /length/);
  await reject("incorrect digest", manifest(m => m.members[0].sha256 = "0".repeat(64)), /SHA-256/);
  await reject("changed image with matching ZIP CRC", f => {
    const bytes = Buffer.from(f.get(image));
    bytes[40] ^= 1;
    f.set(image, bytes);
  }, /SHA-256/);
  await reject("PNG member named with an unrelated digest", manifest(m => m.members[2].sha256 = "0".repeat(64)), /media path/);
  await reject("no image at referenced digest", session(s => s.attachments[0].sha256 = "1".repeat(64)), /referenced/);
  await reject("unreferenced image", session(s => { s.attachments = []; delete s.events[1].payload.imageId; }), /unreferenced/);
  await reject("image over 32 MP", session(s => s.attachments[0].width = 32_000_001), /dimensions/);
  await reject("mismatched dimensions", session(s => s.attachments[0].height++), /dimensions/);
  await reject("invalid PNG with correct hash", f => replaceImage(f, Buffer.from("plain text")), /image type/);
  await reject("truncated image with correct hash", f => replaceImage(f, files.get(image).subarray(0, 55)), /decode/);
  await reject("invalid UTF-8", f => replace(f, first, Buffer.from([0xff])), /UTF-8/);
  await reject("unexpected BOM", f => f.set(root, Buffer.concat([Buffer.from([239,187,191]), files.get(root)])), /UTF-8/);
  await reject("truncated ZIP", unchanged, /ZIP/, {}, bytes => bytes.subarray(0, -12));
  await reject("manifest CRC mismatch with valid JSON", unchanged, /ZIP/, {}, bytes => {
    bytes[bytes.indexOf(files.get(root)) + 1] = 32; // Change only a whitespace byte.
    return bytes;
  });
  await reject("parent traversal in ZIP", unchanged, /ZIP|path/, {}, bytes =>
    Buffer.from(bytes.toString("latin1").replaceAll(first, "../outside.json"), "latin1"));
  await reject("duplicate ZIP entry", unchanged, /ZIP|duplicate/, {}, bytes =>
    Buffer.from(bytes.toString("latin1").replaceAll(second, first), "latin1"));
  await reject("inconsistent local filename", unchanged, /ZIP/, {}, bytes => {
    bytes.write("sessions/9.json", bytes.indexOf(first));
    return bytes;
  });
  // Change the expanded lengths in the central directory. The inventory must
  // reject these declarations before attempting to read any member bodies.
  const MiB = 1024 * 1024;
  const declare = (names, size) => bytes => {
    for (const name of names) {
      const offset = bytes.lastIndexOf(name) - 46;
      assert.equal(bytes.readUInt32LE(offset), 0x02014b50);
      bytes.writeUInt32LE(size, offset + 24);
    }
    return bytes;
  };
  await reject("oversized session", unchanged, /size limit/, {}, declare([first], 32 * MiB + 1));
  await reject("oversized manifest", unchanged, /size limit/, {}, declare([root], 4 * MiB + 1));
  await reject("oversized saved image", unchanged, /size limit/, {}, declare([image], 20 * MiB + 1));
  await reject("sessions plus manifest exceed the combined JSON limit", unchanged,
    /staging limits/, {}, declare([first, second], 32 * MiB));
  const paths = Array.from({ length: 13 }, (_, i) => "media/" + hash(String(i)) + ".png");
  await reject("individually valid sizes exceed the total expanded limit", f => {
    for (const path of paths) f.set(path, files.get(image));
  }, /staging limits/, {}, declare(paths, 20 * MiB));

  const after = new Store(path);
  try {
    assert.equal(after.note(id).body, "Preserve local evidence");
    assert.deepEqual(Buffer.from(after.noteImage(attachment.id).bytes), attachment.bytes);
    const search = after.snapshot({ view: "entries", search: "evidence", pageSize: 10 });
    assert.deepEqual(search.searchPage.hits.map(hit => hit.id), [id]);
    assert.equal(search.archivePage.sessions.length, 1);
  } finally { after.close(); }
});

test("offline checker prints counts only and returns a failure code for an invalid ZIP", async t => {
  const { files, filePath } = await fixture(t);
  const run = () => spawnSync(process.execPath, [join(__dirname, "../dist/check-backup.js"), filePath], { encoding: "utf8" });
  await fs.writeFile(filePath, await zip(files));
  const success = run();
  assert.equal(success.status, 0, success.stderr);
  assert.match(success.stdout, /Sessions: 2.*Unfinished: 1.*Image files: 1/);
  assert.doesNotMatch(success.stdout, /CSV import|Next handoff|Ask whether/);
  await fs.writeFile(filePath, "incomplete");
  const failure = run();
  assert.equal(failure.status, 1);
  assert.match(failure.stderr, /backup ZIP/);
  assert.equal(failure.stdout, "");
});
