const test = require("node:test");
const assert = require("node:assert/strict");
const { mkdtemp, readFile, rm, writeFile } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { _electron } = require("playwright-core");
const { Store } = require("../../dist/store.js");

test("the archive export bridge uses the native dialog destination and reports cancellation", async t => {
  const profile = await mkdtemp(join(tmpdir(), "st-export-bridge-"));
  let app;
  t.after(async () => {
    try {
      if (app) {
        const stop = setTimeout(() => app.process().kill("SIGKILL"), 5000);
        try { await app.close(); } finally { clearTimeout(stop); }
      }
    } finally { await rm(profile, { recursive: true, force: true, maxRetries: 3 }); }
  });
  const db = new Store(join(profile, "session-tape.sqlite"));
  let sessionId;
  try {
    db.start("Export bridge");
    sessionId = db.snapshot("").active.id;
    db.finish(sessionId);
  } finally { db.close(); }
  const filePath = join(profile, "selected.zip");
  await writeFile(filePath, "previous report");

  const packaged = process.env.SESSION_TAPE_PACKAGED_EXECUTABLE;
  app = await _electron.launch({ executablePath: packaged || require("electron"),
    args: [...(packaged ? [] : [join(__dirname, "../..")]), "--user-data-dir=" + profile] });
  const archive = await app.firstWindow();
  await archive.locator("#start-form").waitFor({ state: "visible" });
  await app.evaluate(({ dialog }, destination) => {
    let cancel = true;
    dialog.showSaveDialog = async (parent, options) => {
      if (!parent.webContents.getURL().endsWith("?view=archive") || options.filters[0].extensions[0] !== "zip") {
        throw new Error("Unexpected save dialog");
      }
      const result = { canceled: cancel, filePath: destination };
      cancel = false;
      return result;
    };
  }, filePath);
  const save = page => page.evaluate(id => window.sessionTape.exportMarkdownZip(id, false), sessionId);
  const [panel] = await Promise.all([app.waitForEvent("window"), archive.getByRole("button", { name: "Open panel" }).click()]);
  await panel.waitForLoadState("domcontentloaded");
  assert.deepEqual(await panel.evaluate(id => window.sessionTape.previewMarkdownReport(id), sessionId),
    { ok: false, error: "Preview reports from the archive window." });
  assert.deepEqual(await save(panel), { ok: false, error: "Export reports from the archive window." });
  assert.deepEqual(await panel.evaluate(id => window.sessionTape.exportReportPdf(id, false), sessionId),
    { ok: false, error: "Export reports from the archive window." });
  assert.deepEqual(await save(archive), { ok: true, value: { status: "canceled" } });
  assert.equal(await readFile(filePath, "utf8"), "previous report");
  assert.deepEqual(await save(archive), { ok: true, value: { status: "saved", fileName: "selected.zip" } });
  assert.equal((await readFile(filePath)).readUInt32LE(0), 0x04034b50);
});
