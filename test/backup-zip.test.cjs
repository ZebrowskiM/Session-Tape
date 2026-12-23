const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID, createHash } = require("node:crypto");
const fs = require("node:fs/promises");
const { join } = require("node:path");
const { tmpdir } = require("node:os");
const { ZipReader, Uint8ArrayReader, Uint8ArrayWriter } = require("@zip.js/zip.js");
const { Store } = require("../dist/store.js");
const { saveBackup } = require("../dist/backup-zip.js");
const { prepareImage } = require("../dist/note-image.js");

const archive = { kind: "archive" };
const only = sessionId => ({ kind: "session", sessionId });
const request = (db, scope) => ({ scope, expectedRevision: db.previewBackup(scope).revision });
const digest = bytes => createHash("sha256").update(bytes).digest("hex");

async function fixture(t) {
  const dir = await fs.mkdtemp(join(tmpdir(), "st-backup-zip-"));
  const db = new Store(join(dir, "archive.sqlite"));
  t.after(async () => { db.close(); await fs.rm(dir, { recursive: true, force: true }); });
  const output = join(dir, "output");
  await fs.mkdir(output);
  const filePath = join(output, "backup.ZIP");
  const choose = async () => ({ canceled: false, filePath });
  return { db, output, filePath, choose };
}

async function unpack(filePath) {
  const reader = new ZipReader(new Uint8ArrayReader(await fs.readFile(filePath)), { useWebWorkers: false });
  const files = new Map();
  try {
    for (const entry of await reader.getEntries()) {
      assert.ok(!files.has(entry.filename));
      files.set(entry.filename, Buffer.from(await entry.getData(new Uint8ArrayWriter(), { checkSignature: true })));
    }
  } finally { await reader.close(); }
  const manifest = JSON.parse(files.get("manifest.json"));
  assert.equal(manifest.format, "session-tape-backup");
  assert.equal(manifest.formatVersion, 1);
  assert.equal(files.size, manifest.members.length + 1);
  for (const member of manifest.members) {
    const bytes = files.get(member.path);
    assert.equal(bytes.length, member.byteLength);
    assert.equal(digest(bytes), member.sha256);
  }
  return { files, manifest };
}

test("full, finished and active ZIPs match the store snapshot, down to the exact bytes and hashes", async t => {
  const { db, filePath, choose } = await fixture(t);
  const png = await fs.readFile(join(__dirname, "../examples/backup-v1/media",
    "e3dc7ec8d3b1c421564e54364be0b2d685122bc477e55219de8abeb5ba24c02d.png"));
  const image = await prepareImage(png);
  db.start("CSV / ../ review");
  const finished = db.snapshot("").active.id;
  const id = randomUUID();
  db.addNote({ id, sessionId: finished, body: "Delivery date", imageId: image.id }, image);
  db.finish(finished);
  db.editNote({ id, expectedUpdatedAt: db.note(id).updatedAt, body: "Ship-by date" });
  db.start("Private session");
  const active = db.snapshot("").active.id;
  db.saveDraft({ sessionId: active, expectedRevision: 0, body: "Draft ☕" });
  db.checkpoint("heartbeat");

  const summary = db.previewBackup(archive);
  assert.deepEqual(summary, { scope: archive, revision: summary.revision, sessions: 2, notes: 1, images: 1,
    openSession: "Private session", draft: "text", checkpoint: true });
  assert.ok(!JSON.stringify(summary).includes("Draft ☕"));
  for (const scope of [archive, only(finished), only(active)]) {
    const expected = new Map();
    const reference = db.backupSnapshot(scope, (path, bytes) => { expected.set(path, Buffer.from(bytes)); });
    const saved = await saveBackup(db, request(db, scope), choose);
    assert.deepEqual(saved, { status: "saved", fileName: "backup.ZIP" });
    const { files, manifest } = await unpack(filePath);
    assert.deepEqual(manifest, reference);
    files.delete("manifest.json");
    assert.deepEqual(files, expected);
    if (scope.kind === "session") {
      const record = JSON.parse(files.get("sessions/1.json"));
      assert.equal(record.session.id, scope.sessionId);
      if (scope.sessionId === finished) {
        assert.equal(files.size, 2);
        assert.equal(record.noteVersions[0].body, "Delivery date");
        assert.equal(record.draft, null);
        assert.equal(record.checkpoint, null);
        assert.deepEqual(files.get("media/" + image.sha256 + ".png"), image.bytes);
      } else {
        assert.equal(files.size, 1);
        assert.equal(record.draft.body, "Draft ☕");
        assert.equal(record.checkpoint.source, "heartbeat");
      }
    }
  }
});

test("empty archive writes only a manifest and invalid requests never open a picker", async t => {
  const { db, filePath, choose } = await fixture(t);
  await saveBackup(db, request(db, archive), choose);
  assert.deepEqual((await unpack(filePath)).manifest.members, []);
  const unexpected = () => assert.fail("unexpected picker");
  for (const scope of [null, "archive", only(""), only(randomUUID()), { kind: "archive", sessionId: randomUUID() }]) {
    await assert.rejects(saveBackup(db, { scope, expectedRevision: "x" }, unexpected), /Choose an archive|invalid ID|unavailable/);
  }
  await assert.rejects(saveBackup(db, { scope: archive }, unexpected), /Preview/);
});

test("a changed draft, edit or scope requires a fresh preview, but a heartbeat alone does not", async t => {
  const { db, output, filePath, choose } = await fixture(t);
  db.start("Draft");
  const sessionId = db.snapshot("").active.id;
  const noteId = randomUUID();
  db.addNote({ sessionId, id: noteId, body: "one" });
  const before = request(db, archive);
  db.checkpoint("heartbeat");
  assert.deepEqual(request(db, archive), before);
  const unexpected = () => assert.fail("unexpected picker");
  const changed = { status: "changed" };
  assert.deepEqual(await saveBackup(db, { ...before, scope: only(sessionId) }, unexpected), changed);
  db.editNote({ id: noteId, expectedUpdatedAt: db.note(noteId).updatedAt, body: "two" });
  assert.deepEqual(await saveBackup(db, before, unexpected), changed);
  db.saveDraft({ sessionId, expectedRevision: 0, body: "draft" });
  await fs.writeFile(filePath, "old");
  const result = await saveBackup(db, request(db, archive), async () => {
    db.saveDraft({ sessionId, expectedRevision: 1, body: "updated draft" });
    return choose();
  });
  assert.deepEqual(result, changed);
  assert.equal(await fs.readFile(filePath, "utf8"), "old");
  assert.deepEqual(await fs.readdir(output), ["backup.ZIP"]);
});

test("a panel write between ZIP entries commits normally and belongs to the next backup", async t => {
  const { db, filePath, choose } = await fixture(t);
  db.start("First session");
  db.finish(db.snapshot("").active.id);
  db.start("Open session");
  const sessionId = db.snapshot("").active.id;
  db.saveDraft({ sessionId, expectedRevision: 0, body: "before" });
  const stream = db.streamBackup.bind(db);
  let changed = false;
  t.mock.method(db, "streamBackup", (scope, revision, stage) => stream(scope, revision, async (path, bytes) => {
    await stage(path, bytes);
    if (!changed) {
      db.saveDraft({ sessionId, expectedRevision: 1, body: "after" });
      changed = true;
    }
  }));
  for (const body of ["before", "after"]) {
    await saveBackup(db, request(db, archive), choose);
    const { files, manifest } = await unpack(filePath);
    const member = manifest.members.find(m => m.sessionId === sessionId);
    assert.equal(JSON.parse(files.get(member.path)).draft.body, body);
  }
});

test("cancel and an unsafe extension leave existing files untouched without staging", async t => {
  const { db, filePath, output } = await fixture(t);
  const input = request(db, archive);
  await fs.writeFile(filePath, "original");
  t.mock.method(db, "streamBackup", () => assert.fail("unexpected write"));
  assert.deepEqual(await saveBackup(db, input, async () => ({ canceled: true, filePath })), { status: "canceled" });
  await assert.rejects(saveBackup(db, input, async () => ({ canceled: false, filePath: filePath + ".sqlite" })), /ending in .zip/);
  assert.deepEqual(await fs.readdir(output), ["backup.ZIP"]);
  assert.equal(await fs.readFile(filePath, "utf8"), "original");
});

test("verification rejects incorrect lengths, hashes and missing members even with a valid ZIP CRC", async t => {
  const { db, filePath, output, choose } = await fixture(t);
  db.start("Do not publish unverified data");
  const input = request(db, archive);
  await fs.writeFile(filePath, "original");
  const stream = db.streamBackup.bind(db);
  for (const mode of ["length", "hash", "missing", "extra"]) {
    const mock = t.mock.method(db, "streamBackup", (scope, revision, stage) =>
      stream(scope, revision, async (path, bytes) => {
        if (mode === "extra") await stage("unlisted.json", bytes);
        if (mode === "hash") bytes[0] ^= 1;
        if (mode !== "missing") await stage(path, mode === "length" ? bytes.subarray(1) : bytes);
      }));
    await assert.rejects(saveBackup(db, input, choose), /verification failed/);
    mock.mock.restore();
    assert.deepEqual(await fs.readdir(output), ["backup.ZIP"]);
    assert.equal(await fs.readFile(filePath, "utf8"), "original");
  }
  await saveBackup(db, input, choose);
  assert.equal((await unpack(filePath)).manifest.members.length, 1);
});

test("readback catches a damaged staged file and a failed flush preserves the old backup", async t => {
  const { db, filePath, output, choose } = await fixture(t);
  db.start("Test readback");
  await fs.writeFile(filePath, "original");
  const open = fs.open;
  for (const failure of ["corruption", "disk full"]) {
    const mock = t.mock.method(fs, "open", async (...args) => {
      const file = await open(...args);
      const sync = file.sync.bind(file);
      t.mock.method(file, "sync", async () => {
        if (failure === "disk full") throw Object.assign(Error("full"), { code: "ENOSPC" });
        await sync();
        await file.truncate(10);
      });
      return file;
    });
    await assert.rejects(saveBackup(db, request(db, archive), choose),
      failure === "disk full" ? /enough space to save the backup/ : /verification failed/);
    mock.mock.restore();
    assert.equal(await fs.readFile(filePath, "utf8"), "original");
    assert.deepEqual(await fs.readdir(output), ["backup.ZIP"]);
  }
});

test("an interrupted entry write or failed replacement cleans up and allows a new backup", async t => {
  const { db, output, filePath, choose } = await fixture(t);
  db.start("Retry");
  const sessionId = db.snapshot("").active.id;
  await fs.writeFile(filePath, "previous");
  const open = fs.open;
  for (const failure of ["write", "rename"]) {
    const mock = failure === "write"
      ? t.mock.method(fs, "open", async (...args) => {
        const file = await open(...args);
        const write = file.writeFile.bind(file);
        let started = false;
        t.mock.method(file, "writeFile", async chunk => {
          if (started) throw Object.assign(Error("disk full"), { code: "ENOSPC" });
          await write(chunk);
          started = true;
        });
        return file;
      })
      : t.mock.method(fs, "rename", async () => { throw Object.assign(Error("busy"), { code: "EBUSY" }); });
    await assert.rejects(saveBackup(db, request(db, archive), choose),
      failure === "write" ? /enough space/ : /writable folder/);
    mock.mock.restore();
    assert.deepEqual(await fs.readdir(output), ["backup.ZIP"]);
    assert.equal(await fs.readFile(filePath, "utf8"), "previous");
  }
  db.addNote({ sessionId, id: randomUUID(), body: "Saved after failure" });
  await saveBackup(db, request(db, archive), choose);
  const { files } = await unpack(filePath);
  assert.equal(JSON.parse(files.get("sessions/1.json")).notes[0].body, "Saved after failure");
});
