const test = require("node:test");
const assert = require("node:assert/strict");
const { mkdtemp, readFile, rm, writeFile } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { _electron } = require("playwright-core");
const { ZipReader, Uint8ArrayReader, TextWriter } = require("@zip.js/zip.js");
const { Store } = require("../../dist/store.js");

test("archive backup previews both scopes, handles a panel change and saves only the confirmed session", async t => {
  const profile = await mkdtemp(join(tmpdir(), "st-backup-preview-"));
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
  db.start("Private session");
  const finished = db.snapshot("").active.id;
  db.finish(finished);
  db.start("CSV <b>review</b>");
  const active = db.snapshot("").active.id;
  db.saveDraft({ sessionId: active, expectedRevision: 0, body: "Keep both rows." });
  db.close();

  const output = join(profile, "backup.zip");
  await writeFile(output, "prior backup");
  const packaged = process.env.SESSION_TAPE_PACKAGED_EXECUTABLE;
  app = await _electron.launch({ executablePath: packaged || require("electron"),
    args: [...(packaged ? [] : [join(__dirname, "../..")]), "--user-data-dir=" + profile] });
  const page = await app.firstWindow();
  page.setDefaultTimeout(8000);
  await app.evaluate(({ dialog }, filePath) => {
    const choices = [{ canceled: true, filePath }, { canceled: false, filePath: filePath + ".sqlite" },
      { canceled: false, filePath }];
    dialog.showSaveDialog = async () => {
      const choice = choices.shift();
      if (choices.length === 0) await new Promise(resolve => { globalThis.finishPicker = resolve; });
      return choice;
    };
  }, output);
  const [panel] = await Promise.all([
    app.waitForEvent("window"), page.getByRole("button", { name: "Open panel" }).click(),
  ]);
  await panel.waitForFunction(() => document.querySelector("#note").value === "Keep both rows.");
  assert.ok(await panel.locator("#backup-open").isHidden());
  const denied = await panel.evaluate(async () => [
    await window.sessionTape.previewBackup({ kind: "archive" }),
    await window.sessionTape.saveBackup({ kind: "archive" }, "invalid"),
  ]);
  for (const reply of denied) assert.match(reply.error, /archive window/);

  const open = page.getByRole("button", { name: "Create backup…" });
  const modal = page.getByRole("dialog", { name: "Create backup" });
  const scope = modal.getByLabel("What to back up");
  const save = modal.getByRole("button", { name: "Save backup…" });
  const focusIs = locator => locator.evaluate(el => document.activeElement === el);
  await page.bringToFront();
  await page.locator("#session-filter").selectOption(finished);
  await open.press("Enter");
  await modal.getByText(/Only Private session/).waitFor();
  assert.ok(await focusIs(scope));
  assert.deepEqual(await modal.locator("dd").allTextContents(), ["1", "0", "0", "None", "None"]);
  await page.keyboard.press("Escape");
  await modal.waitFor({ state: "hidden" });
  assert.ok(await focusIs(open));

  await page.locator("#session-filter").selectOption("");
  await open.press("Enter");
  await modal.getByText(/Entire archive, regardless/).waitFor();
  assert.deepEqual(await modal.locator("dd").allTextContents(), ["2", "0", "0", "Included", "Included"]);
  await scope.selectOption(active);
  await modal.getByText(/Only CSV <b>review<\/b>/).waitFor();
  assert.equal(await modal.locator("b").count(), 0);
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  assert.ok(await focusIs(save));
  await page.keyboard.press("Enter");
  await modal.getByText("Save canceled.").waitFor();
  assert.equal(await readFile(output, "utf8"), "prior backup");
  assert.ok(await focusIs(save));

  await panel.bringToFront();
  await panel.locator("#note").press(process.platform === "darwin" ? "Meta+Enter" : "Control+Enter");
  await panel.getByText("Note saved.", { exact: true }).waitFor();
  await page.locator("#notes").getByText("Keep both rows.", { exact: true }).waitFor();
  await page.bringToFront();
  await save.press("Enter");
  await modal.getByText(/Review the updated preview/).waitFor();
  assert.deepEqual(await modal.locator("dd").allTextContents(), ["1", "1", "0", "Cleared revision only", "Included"]);
  await save.press("Enter");
  await modal.getByText(/filename ending in .zip/).waitFor();
  assert.equal(await readFile(output, "utf8"), "prior backup");
  await save.press("Enter");
  await modal.getByText("Saving and verifying backup…").waitFor();
  await page.keyboard.press("Escape");
  assert.equal(await save.isDisabled(), true);
  const duplicate = await page.evaluate(() => window.sessionTape.saveBackup({ kind: "archive" }, "busy"));
  assert.match(duplicate.error, /current operation/);
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows().find(win => win.webContents.getURL().endsWith("?view=archive")).close();
    globalThis.finishPicker();
  });
  await page.getByText("Saved and verified backup.zip.").waitFor();
  assert.ok(await focusIs(open));
  const reader = new ZipReader(new Uint8ArrayReader(await readFile(output)), { useWebWorkers: false });
  try {
    const entries = await reader.getEntries();
    assert.deepEqual(entries.map(e => e.filename).sort(), ["manifest.json", "sessions/1.json"]);
    const record = JSON.parse(await entries.find(e => e.filename === "sessions/1.json").getData(new TextWriter()));
    assert.equal(record.session.id, active);
    assert.equal(record.notes[0].body, "Keep both rows.");
    assert.equal(record.draft.body, "");
    assert.ok(record.checkpoint);
  } finally { await reader.close(); }
});
