const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs/promises");
const { tmpdir } = require("node:os");
const path = require("node:path");
const { ZipReader, Uint8ArrayReader, Uint8ArrayWriter } = require("@zip.js/zip.js");
const sharp = require("sharp");
const { Store } = require("../dist/store.js");
const { prepareImage } = require("../dist/note-image.js");
const { exportMarkdownZip } = require("../dist/report-zip.js");

async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(tmpdir(), "st-report-zip-"));
  const db = new Store(":memory:");
  t.after(async () => { db.close(); await fs.rm(dir, { recursive: true, force: true }); });
  db.start("CSV handoff");
  const sessionId = db.snapshot("").active.id;
  const id = randomUUID();
  const png = await sharp({ create: { width: 3, height: 2, channels: 3, background: "yellow" } }).png().toBuffer();
  const image = await prepareImage(png);
  db.addNote({ sessionId, id, imageId: image.id, body: "Keep both rows" }, image);
  db.finish(sessionId);
  db.editNote({ id, expectedUpdatedAt: db.note(id).updatedAt, body: "Ship-by dates were blank", reason: "Checked headers" });
  const filePath = path.join(dir, "handoff.zip");
  return { dir, db, filePath, image, sessionId, choose: async () => ({ canceled: false, filePath }) };
}

async function readZip(filePath) {
  const reader = new ZipReader(new Uint8ArrayReader(await fs.readFile(filePath)), { useWebWorkers: false });
  try {
    const members = new Map();
    for (const entry of await reader.getEntries()) {
      assert.ok(!members.has(entry.filename));
      members.set(entry.filename, Buffer.from(await entry.getData(new Uint8ArrayWriter(), { checkSignature: true })));
    }
    return members;
  } finally { await reader.close(); }
}

test("a moved ZIP contains the rendered correction link and the matching full-size image", async t => {
  const { dir, db, filePath, image, sessionId, choose } = await fixture(t);
  await fs.writeFile(filePath, "previous export");
  const result = await exportMarkdownZip(db, { sessionId, includeImages: true }, choose);
  assert.deepEqual(result, { status: "saved", fileName: "handoff.zip" });
  const moved = path.join(dir, "reader");
  await fs.mkdir(moved);
  const archive = path.join(moved, "renamed.zip");
  await fs.rename(filePath, archive);
  const files = await readZip(archive);
  assert.deepEqual([...files.keys()], ["report.md", "assets/image-2.png"]);
  const report = files.get("report.md").toString();
  const [, fragment] = report.match(/Original entry: \[Event 2\]\(#([\w-]+)\)/);
  assert.ok(report.includes(`<a id="${fragment}"></a>`));
  assert.match(report, /Keep both rows[\s\S]+Amendments after finish[\s\S]+Ship-by dates were blank/);
  const [, imagePath] = report.match(/\[Open attached image [^\]]+\]\(([^)]+)\)/);
  assert.deepEqual(files.get(imagePath), image.bytes);
  assert.ok(!report.includes(dir));
});

test("cancel leaves the destination untouched and an omitted image is never read", async t => {
  const { db, dir, filePath, sessionId, choose } = await fixture(t);
  await fs.writeFile(filePath, "prior ZIP");
  t.mock.method(db, "noteImage", () => assert.fail("unexpected image read"));
  assert.deepEqual(await exportMarkdownZip(db, { sessionId, includeImages: true },
    async () => ({ canceled: true, filePath })), { status: "canceled" });
  assert.equal(await fs.readFile(filePath, "utf8"), "prior ZIP");
  assert.deepEqual(await fs.readdir(dir), ["handoff.zip"]);
  await exportMarkdownZip(db, { sessionId, includeImages: false }, choose);
  const files = await readZip(filePath);
  assert.deepEqual([...files.keys()], ["report.md"]);
  assert.match(files.get("report.md").toString(), /Image omitted from this report/);
});

test("an unavailable or changed image preserves the prior output and a retry succeeds", async t => {
  const { db, dir, filePath, sessionId, choose, image } = await fixture(t);
  const input = { sessionId, includeImages: true };
  await fs.writeFile(filePath, "prior ZIP");
  for (const result of [undefined, { mime: image.mime, bytes: Buffer.alloc(image.bytes.length) }]) {
    const mock = t.mock.method(db, "noteImage", () => result);
    await assert.rejects(exportMarkdownZip(db, input, choose), /image changed or is unavailable/);
    mock.mock.restore();
    assert.equal(await fs.readFile(filePath, "utf8"), "prior ZIP");
    assert.deepEqual(await fs.readdir(dir), ["handoff.zip"]);
  }
  await exportMarkdownZip(db, input, choose);
  assert.equal((await readZip(filePath)).size, 2);
});

test("a mid-write error and a failed rename both leave the previous ZIP byte-for-byte intact", async t => {
  const { db, dir, filePath, sessionId, choose } = await fixture(t);
  const input = { sessionId, includeImages: true };
  await exportMarkdownZip(db, input, choose);
  const original = await fs.readFile(filePath);
  const open = fs.open;
  const writeFailure = t.mock.method(fs, "open", async (...args) => {
    const file = await open(...args);
    const write = file.writeFile.bind(file);
    let written = false;
    t.mock.method(file, "writeFile", async chunk => {
      if (written) throw new Error("injected disk full");
      await write(chunk);
      written = true;
    });
    return file;
  });
  await assert.rejects(exportMarkdownZip(db, input, choose), /injected disk full/);
  writeFailure.mock.restore();
  assert.deepEqual(await fs.readFile(filePath), original);
  assert.deepEqual(await fs.readdir(dir), ["handoff.zip"]);

  t.mock.method(fs, "rename", async () => { throw new Error("injected publication error"); });
  await assert.rejects(exportMarkdownZip(db, input, choose), /injected publication error/);
  assert.deepEqual(await fs.readFile(filePath), original);
  assert.deepEqual(await fs.readdir(dir), ["handoff.zip"]);
});

test("invalid requests never stage a file or overwrite another file type", async t => {
  const { db, dir, sessionId } = await fixture(t);
  const choose = () => assert.fail("invalid request opened a dialog");
  await assert.rejects(exportMarkdownZip(db, { sessionId, includeImages: "false" }, choose), /include images/);
  db.start("Still recording");
  await assert.rejects(exportMarkdownZip(db, { sessionId: db.snapshot("").active.id, includeImages: false }, choose),
    /finished session/);
  const filePath = path.join(dir, "keep.sqlite");
  await fs.writeFile(filePath, "unrelated content");
  await assert.rejects(exportMarkdownZip(db, { sessionId, includeImages: false }, async () => ({ canceled: false, filePath })),
    /filename ending in .zip/);
  assert.equal(await fs.readFile(filePath, "utf8"), "unrelated content");
  assert.deepEqual(await fs.readdir(dir), ["keep.sqlite"]);
});

test("save checks the preview before opening the picker and keeps that snapshot through publication", async t => {
  const { db, filePath, sessionId, choose } = await fixture(t);
  const { counts } = db.reportSnapshot(sessionId);
  const input = { sessionId, includeImages: false, expectedEventCount: counts.originalEvents + counts.amendments };
  await exportMarkdownZip(db, input, async () => {
    db.addLateNote({ sessionId, id: randomUUID(), body: "Added while choosing the destination" });
    return choose();
  });
  const published = (await readZip(filePath)).get("report.md").toString();
  assert.doesNotMatch(published, /Added while choosing the destination/);
  assert.deepEqual(await exportMarkdownZip(db, input, () => assert.fail("stale preview opened the picker")), { status: "changed" });
});
