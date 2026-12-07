const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { mkdtemp, readFile, rm, writeFile } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { _electron } = require("playwright-core");
const { ZipReader, Uint8ArrayReader, Uint8ArrayWriter } = require("@zip.js/zip.js");
const sharp = require("sharp");
const { Store } = require("../../dist/store.js");
const { prepareImage } = require("../../dist/note-image.js");

async function readBundle(file) {
  const reader = new ZipReader(new Uint8ArrayReader(await readFile(file)), { useWebWorkers: false });
  try {
    const members = new Map();
    for (const entry of await reader.getEntries()) {
      members.set(entry.filename, Buffer.from(await entry.getData(new Uint8ArrayWriter(), { checkSignature: true })));
    }
    return members;
  } finally { await reader.close(); }
}

test("keyboard preview and saved ZIP agree across image choices, cancellation and a new amendment", async t => {
  const profile = await mkdtemp(join(tmpdir(), "st-report-preview-"));
  let app;
  t.after(async () => {
    try {
      if (app) {
        const stop = setTimeout(() => app.process().kill("SIGKILL"), 5000);
        try { await app.close(); } finally { clearTimeout(stop); }
      }
    } finally { await rm(profile, { recursive: true, force: true, maxRetries: 3 }); }
  });
  const png = await sharp({ create: { width: 4, height: 3, channels: 3, background: "yellow" } }).png().toBuffer();
  const image = await prepareImage(png);
  const db = new Store(join(profile, "session-tape.sqlite"));
  let sessionId, activeId, emptyId;
  try {
    db.start("CSV handoff");
    sessionId = db.snapshot("").active.id;
    const id = randomUUID();
    db.addNote({ sessionId, id, imageId: image.id, body: "Keep both rows. <img> is literal." }, image);
    db.finish(sessionId);
    db.editNote({ id, expectedUpdatedAt: db.note(id).updatedAt, body: "Only the ship-by field was blank." });
    db.addLateNote({ sessionId, id: randomUUID(), body: "Checked with the reviewer." });
    db.start("No attachments");
    emptyId = db.snapshot("").active.id;
    db.finish(emptyId);
    db.start("Unfinished");
    activeId = db.snapshot("").active.id;
  } finally { db.close(); }

  const output = join(profile, "report.zip");
  await writeFile(output, "previous report");
  const packaged = process.env.SESSION_TAPE_PACKAGED_EXECUTABLE;
  app = await _electron.launch({ executablePath: packaged || require("electron"),
    args: [...(packaged ? [] : [join(__dirname, "../..")]), "--user-data-dir=" + profile] });
  const page = await app.firstWindow();
  page.setDefaultTimeout(8000);
  await app.evaluate(({ dialog }, filePath) => {
    const choices = [{ canceled: true, filePath }, { canceled: false, filePath },
      { canceled: false, filePath: filePath + ".txt" }, { canceled: false, filePath }];
    dialog.showSaveDialog = async () => choices.shift();
  }, output);
  const sessions = page.locator("#session-filter");
  const open = page.getByRole("button", { name: "Export Markdown report…" });
  const modal = page.getByRole("dialog", { name: "Export Markdown report" });
  const save = modal.getByRole("button", { name: "Save ZIP…" });
  const images = modal.getByLabel("Include images");
  const source = modal.locator("pre");
  const focusIs = locator => locator.evaluate(el => document.activeElement === el);

  await sessions.selectOption(activeId);
  assert.equal(await open.isVisible(), false);
  await sessions.selectOption(emptyId);
  await open.press("Enter");
  await modal.getByText("No images in this session.").waitFor();
  assert.equal(await images.isDisabled(), true);
  await page.keyboard.press("Escape");
  await modal.waitFor({ state: "hidden" });
  assert.ok(await focusIs(open));

  await sessions.selectOption(sessionId);
  await open.press("Enter");
  await modal.getByText("CSV handoff", { exact: true }).waitFor();
  assert.deepEqual(await modal.locator("dd").allTextContents(), ["3", "1", "2"]);
  assert.equal(await images.isChecked(), false);
  await modal.getByText("1 image omitted. Captions are included.").waitFor();
  await page.keyboard.press("Tab");
  assert.ok(await focusIs(images));
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await source.waitFor();
  const without = await source.textContent();
  assert.match(without, /Image omitted from this report/);
  assert.match(without, /Keep both rows. <img> is literal/);
  assert.equal(await source.locator("img").count(), 0);

  await page.keyboard.press("Tab");
  assert.ok(await focusIs(source));
  await page.keyboard.press("Tab");
  assert.ok(await focusIs(modal.getByRole("button", { name: "Cancel" })));
  await page.keyboard.press("Tab");
  assert.ok(await focusIs(save));
  await page.keyboard.press("Enter");
  await modal.getByText("Save canceled.").waitFor();
  assert.ok(await focusIs(save));
  assert.equal(await readFile(output, "utf8"), "previous report");
  await page.keyboard.press("Enter");
  await page.getByText("Saved report.zip.", { exact: true }).waitFor();
  assert.ok(await focusIs(open));
  const omitted = await readBundle(output);
  assert.deepEqual([...omitted.keys()], ["report.md"]);
  assert.equal(omitted.get("report.md").toString(), without);

  await open.press("Enter");
  await images.press("Space");
  await modal.getByText("1 image included. Captions are included.").waitFor();
  const late = await page.evaluate(id => window.sessionTape.addLateNote({ sessionId: id,
    id: crypto.randomUUID(), body: "Follow-up after preview." }), sessionId);
  assert.ok(late.ok);
  await save.press("Enter");
  await modal.getByText("This session changed. Review the updated report before saving.").waitFor();
  assert.deepEqual(await modal.locator("dd").allTextContents(), ["3", "1", "3"]);
  assert.ok(await images.isChecked());
  await modal.getByText("Preview report.md", { exact: true }).press("Enter");
  const withImages = await source.textContent();
  assert.match(withImages, /Follow-up after preview/);
  assert.match(withImages, /\(assets\/image-2.png\)/);
  await save.press("Enter");
  await modal.getByText("Choose a filename ending in .zip.").waitFor();
  await page.keyboard.press("Enter");
  await page.getByText("Saved report.zip.", { exact: true }).waitFor();
  const included = await readBundle(output);
  assert.equal(included.get("report.md").toString(), withImages);
  assert.deepEqual(included.get("assets/image-2.png"), image.bytes);

  // The timeline can also be opened from search results with no session filter.
  await sessions.selectOption("");
  await open.waitFor({ state: "hidden" });
  await page.locator("#archive-view").selectOption("sessions");
  await page.locator("#search").fill("CSV handoff");
  await page.getByRole("button", { name: "Open session" }).press("Enter");
  await open.press("Enter");
  await modal.getByText("CSV handoff", { exact: true }).waitFor();
  assert.equal(await images.isChecked(), false);
  await modal.getByRole("button", { name: "Cancel" }).press("Enter");
  await modal.waitFor({ state: "hidden" });
  assert.ok(await focusIs(open));
});
