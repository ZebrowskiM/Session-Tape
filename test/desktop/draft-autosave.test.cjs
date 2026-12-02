const assert = require("node:assert/strict");
const { mkdtemp, rm } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const test = require("node:test");
const { _electron: electron } = require("playwright-core");

async function launch(profile) {
  const packaged = process.env.SESSION_TAPE_PACKAGED_EXECUTABLE;
  const args = packaged ? [] : [join(__dirname, "../..")];
  const app = await electron.launch({
    executablePath: packaged || require("electron"),
    args: [...args, "--user-data-dir=" + profile],
    timeout: 30_000,
  });
  const archive = await app.firstWindow();
  archive.setDefaultTimeout(10_000);
  return { app, archive };
}

async function session(t) {
  const profile = await mkdtemp(join(tmpdir(), "session-tape-autosave-"));
  const instance = await launch(profile);
  t.after(async () => {
    await instance.app.close();
    await rm(profile, { recursive: true, force: true, maxRetries: 3 });
  });
  const { archive } = instance;
  await archive.locator("#title").fill("CSV handoff");
  await archive.getByRole("button", { name: "Start", exact: true }).click();
  await archive.locator("#note").waitFor();
  return Object.assign(instance, { profile });
}

async function openPanel({ app, archive }) {
  const [panel] = await Promise.all([
    app.waitForEvent("window"),
    archive.getByRole("button", { name: "Open panel" }).click(),
  ]);
  panel.setDefaultTimeout(10_000);
  await panel.locator("#note").click();
  return panel;
}

function execute(profile, sql) {
  const db = new DatabaseSync(join(profile, "session-tape.sqlite"));
  try { db.exec(sql); } finally { db.close(); }
}

async function stored(page) {
  return page.evaluate(async () => {
    const result = await window.sessionTape.snapshot("");
    if (!result.ok) throw new Error(result.error);
    return result.value.draft;
  });
}

// Leave window focus alone so the two editors can both have a pending debounce.
async function typeInPlace(page, text) {
  await page.locator("#note").evaluate((field, value) => {
    field.value = value;
    field.dispatchEvent(new Event("input", { bubbles: true }));
  }, text);
}

async function pauseTimers(page) {
  const time = new Date("2025-01-01T12:00:00Z");
  await page.clock.install({ time });
  await page.clock.pauseAt(new Date(time.getTime() + 1000));
}

test("typing autosaves after 500 ms, syncs both editors and restores text after relaunch", async t => {
  const instance = await session(t);
  const { archive } = instance;
  const panel = await openPanel(instance);
  await pauseTimers(panel);
  const text = "  Keep both flagged rows.\n";
  await typeInPlace(panel, text);
  assert.match(await panel.locator("#draft-status").innerText(), /pending/i);
  await panel.clock.runFor(499);
  assert.equal((await stored(archive)).revision, 0);
  await panel.clock.runFor(1);
  await archive.getByText("Draft text saved.", { exact: true }).waitFor();
  assert.equal(await archive.locator("#note").inputValue(), text);
  assert.equal((await stored(archive)).revision, 1);
  assert.equal(await archive.locator("#notes li").count(), 0);

  await instance.app.close();
  Object.assign(instance, await launch(instance.profile));
  const reopened = instance.archive;
  await reopened.getByText("Draft text saved.", { exact: true }).waitFor();
  assert.equal(await reopened.locator("#note").inputValue(), text);
  await reopened.locator("#note").fill("");
  await reopened.locator("#note").blur();
  await reopened.waitForFunction(async () => (await window.sessionTape.snapshot("")).value.draft.body === "");
  assert.equal((await stored(reopened)).revision, 2);
});

test("a concurrent edit survives a conflict and a late timer cannot revive a submitted note", async t => {
  const instance = await session(t);
  const { archive } = instance;
  const panel = await openPanel(instance);
  await pauseTimers(archive);
  await typeInPlace(archive, "My local correction");
  await typeInPlace(panel, "Keep both rows");
  await panel.locator("#note").blur();
  const reload = archive.getByRole("button", { name: "Load saved text" });
  await reload.waitFor();
  assert.equal(await archive.locator("#note").inputValue(), "My local correction");
  assert.equal(await archive.locator("#save-note").isDisabled(), true);
  await panel.locator("#save-note").click();
  await panel.getByText("Note saved.", { exact: true }).waitFor();
  await archive.clock.runFor(600);
  assert.equal((await stored(archive)).body, "");
  assert.equal(await archive.locator("#note").inputValue(), "My local correction");
  await reload.click();
  assert.equal(await archive.locator("#note").inputValue(), "");
  assert.equal((await stored(archive)).revision, 2);
  assert.deepEqual(await archive.locator("#notes .note-text").allTextContents(), ["Keep both rows"]);
});

test("Hide flushes pending text and a failed write leaves the panel open for retry", async t => {
  const instance = await session(t);
  const panel = await openPanel(instance);
  const win = await instance.app.browserWindow(panel);
  await pauseTimers(panel);
  execute(instance.profile, `CREATE TRIGGER reject_draft BEFORE INSERT ON note_drafts
    BEGIN SELECT RAISE(ABORT, 'write failed'); END;`);
  await typeInPlace(panel, "Which field was blank?");
  await panel.getByRole("button", { name: "Hide panel" }).click();
  const retry = panel.getByRole("button", { name: "Retry save" });
  await retry.waitFor();
  assert.equal(await win.evaluate(window => window.isVisible()), true);
  assert.equal(await panel.locator("#note").inputValue(), "Which field was blank?");
  assert.equal((await stored(instance.archive)).revision, 0);
  execute(instance.profile, "DROP TRIGGER reject_draft");
  await retry.click();
  await panel.getByText("Draft text saved.", { exact: true }).waitFor();
  await typeInPlace(panel, "Only delivery dates were blank.");
  await panel.getByRole("button", { name: "Hide panel" }).click();
  await instance.archive.getByText("Draft text saved.", { exact: true }).waitFor();
  assert.equal((await stored(instance.archive)).body, "Only delivery dates were blank.");
  await t.waitFor(async () => assert.equal(await win.evaluate(window => window.isVisible()), false));
});

test("a hide request waits for the pending draft and keeps the panel visible on failure", async t => {
  const instance = await session(t);
  const panel = await openPanel(instance);
  const win = await instance.app.browserWindow(panel);
  await pauseTimers(panel);
  execute(instance.profile, `CREATE TRIGGER reject_hide BEFORE INSERT ON note_drafts
    BEGIN SELECT RAISE(ABORT, 'write failed'); END;`);
  await typeInPlace(panel, "Still typing before hide");
  const hide = () => panel.evaluate(() => window.sessionTape.hidePanel());
  const failed = await hide();
  assert.equal(failed.ok, false);
  assert.equal(await win.evaluate(window => window.isVisible()), true);
  assert.equal(await panel.locator("#note").inputValue(), "Still typing before hide");
  execute(instance.profile, "DROP TRIGGER reject_hide");
  assert.equal((await hide()).ok, true);
  assert.equal((await stored(instance.archive)).body, "Still typing before hide");
});

test("a failed shortcut submission keeps a recoverable draft and retry saves exactly one note", async t => {
  const { archive, profile } = await session(t);
  await pauseTimers(archive);
  execute(profile, `CREATE TRIGGER reject_note BEFORE INSERT ON notes
    BEGIN SELECT RAISE(ABORT, 'write failed'); END;`);
  const note = archive.locator("#note");
  const shortcut = process.platform === "darwin" ? "Meta+Enter" : "Control+Enter";
  await note.fill("Keep the original note.");
  await note.press(shortcut);
  await archive.getByText("Draft text saved.", { exact: true }).waitFor();
  assert.equal(await note.inputValue(), "Keep the original note.");
  assert.equal((await stored(archive)).revision, 1);
  assert.equal(await archive.locator("#notes li").count(), 0);

  execute(profile, "DROP TRIGGER reject_note");
  await note.press(shortcut);
  await archive.getByText("Note saved.", { exact: true }).waitFor();
  await archive.locator("#notes .note-text").waitFor();
  assert.deepEqual(await archive.locator("#notes .note-text").allTextContents(), ["Keep the original note."]);
  assert.equal((await stored(archive)).body, "");
});

test("native panel close saves the final keystrokes before the debounce fires", async t => {
  const instance = await session(t);
  const panel = await openPanel(instance);
  await pauseTimers(panel);
  await typeInPlace(panel, "Before closing the panel");
  const win = await instance.app.browserWindow(panel);
  await Promise.all([panel.waitForEvent("close"), win.evaluate(window => window.close())]);
  assert.equal((await stored(instance.archive)).body, "Before closing the panel");
});

test("orderly quit keeps both windows on write failure and saves the pending draft on retry", async t => {
  const instance = await session(t);
  const panel = await openPanel(instance);
  await pauseTimers(panel);
  await typeInPlace(panel, "Last edit before quitting");
  execute(instance.profile, `CREATE TRIGGER reject_quit BEFORE INSERT ON note_drafts
    BEGIN SELECT RAISE(ABORT, 'write failed'); END;`);
  await instance.app.evaluate(({ app }) => app.quit());
  await panel.getByRole("button", { name: "Retry save" }).waitFor();
  await t.waitFor(async () => assert.equal(await panel.evaluate(() => document.body.inert), false));
  assert.equal(instance.app.windows().length, 2);
  assert.equal(await panel.locator("#note").inputValue(), "Last edit before quitting");
  execute(instance.profile, "DROP TRIGGER reject_quit");
  await Promise.all([
    instance.app.waitForEvent("close", { timeout: 10000 }),
    instance.app.evaluate(({ app }) => app.quit()),
  ]);
  Object.assign(instance, await launch(instance.profile));
  await instance.archive.getByText("Draft text saved.", { exact: true }).waitFor();
  assert.equal(await instance.archive.locator("#note").inputValue(), "Last edit before quitting");
});

test("Finish reviews pending panel text, keeps working on Escape, and rejects a stale discard", async t => {
  const instance = await session(t);
  const { archive } = instance;
  const panel = await openPanel(instance);
  await pauseTimers(panel);
  await typeInPlace(panel, "Retain both rows");
  const finish = archive.getByRole("button", { name: "Finish session" });
  const dialog = archive.getByRole("dialog", { name: "Finish with this draft?" });
  await finish.click();
  await dialog.getByText("Retain both rows").waitFor();
  await archive.keyboard.press("Escape");
  assert.equal((await stored(archive)).body, "Retain both rows");
  await finish.click();
  await dialog.waitFor();
  await typeInPlace(panel, "Retain both rows after verifying the source");
  await dialog.getByRole("button", { name: "Discard and finish" }).click();
  await archive.getByText("The draft changed. Review it again before finishing.").waitFor();
  assert.equal((await stored(archive)).body, "Retain both rows after verifying the source");
  await finish.click();
  await dialog.getByText("Retain both rows after verifying the source").waitFor();
  await dialog.getByRole("button", { name: "Discard and finish" }).click();
  await archive.getByText("Session finished.", { exact: true }).waitFor();
  await panel.locator("#start-form").waitFor();
  assert.equal(await panel.locator("#note-form").isHidden(), true);
  assert.equal(await stored(archive), null);
  assert.equal(await archive.locator("#notes li").count(), 0);
});

test("an image draft finishes in its own window and survives a failed Finish", async t => {
  const instance = await session(t);
  const { archive } = instance;
  const panel = await openPanel(instance);
  const png = await require("sharp")({ create: { width: 2, height: 2, channels: 3, background: "red" } }).png().toBuffer();
  await panel.locator("#image-file").setInputFiles({ name: "marked-line.png", mimeType: "image/png", buffer: png });
  await panel.locator("#image-preview").waitFor();
  await archive.locator("#finish").click();
  await panel.getByText("Finish in this window to include the image, or remove it first.").waitFor();
  assert.equal((await stored(panel)).revision, 0);
  execute(instance.profile, `CREATE TRIGGER fail_finish BEFORE UPDATE OF finished_at ON sessions
    BEGIN SELECT RAISE(ABORT, 'write failed'); END;`);
  const finish = panel.getByRole("button", { name: "Finish session" });
  const save = panel.getByRole("button", { name: "Save and finish" });
  await finish.click();
  await save.click();
  await panel.getByText("The operation failed. Check local storage and try again.", { exact: true }).waitFor();
  assert.equal(await panel.locator("#image-preview").isVisible(), true);
  assert.equal(await archive.locator("#notes li").count(), 0);
  execute(instance.profile, "DROP TRIGGER fail_finish");
  await finish.click();
  await save.click();
  await archive.locator("#notes .image-thumb img").waitFor();
  assert.equal(await archive.locator("#notes li").count(), 1);
  assert.equal(await stored(archive), null);
});

test("Save and finish records the reviewed text once, and a later empty session finishes directly", async t => {
  const { archive } = await session(t);
  await archive.locator("#note").fill("Only the delivery dates were blank.");
  const finish = archive.getByRole("button", { name: "Finish session" });
  await finish.click();
  await archive.getByRole("button", { name: "Keep working" }).click();
  assert.equal((await stored(archive)).body, "Only the delivery dates were blank.");
  await finish.click();
  await archive.getByRole("button", { name: "Save and finish" }).click();
  await archive.locator("#start-form").waitFor();
  assert.deepEqual(await archive.locator("#notes .note-text").allTextContents(), ["Only the delivery dates were blank."]);
  await archive.locator("#title").fill("Next session");
  await archive.getByRole("button", { name: "Start", exact: true }).click();
  await finish.click();
  await archive.locator("#start-form").waitFor();
  assert.equal(await archive.locator("#finish-dialog").isVisible(), false);
  assert.equal(await archive.locator("#notes li").count(), 1);
});
