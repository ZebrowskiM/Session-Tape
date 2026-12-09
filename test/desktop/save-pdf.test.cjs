const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { mkdir, mkdtemp, readdir, readFile, rm } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const sharp = require("sharp");
const { _electron } = require("playwright-core");
const { Store } = require("../../dist/store.js");
const { prepareImage } = require("../../dist/note-image.js");

test("Save PDF preserves an existing report on cancel and incomplete output, then replaces it on retry", async t => {
  const profile = await mkdtemp(join(tmpdir(), "st-save-pdf-"));
  let app;
  t.after(async () => {
    try {
      if (app) {
        const stop = setTimeout(() => app.process().kill("SIGKILL"), 5000);
        try { await app.close(); } finally { clearTimeout(stop); }
      }
    } finally { await rm(profile, { recursive: true, force: true, maxRetries: 3 }); }
  });
  const image = await prepareImage(await sharp({ create: { width: 10, height: 8, channels: 3, background: "navy" } }).png().toBuffer());
  const db = new Store(join(profile, "session-tape.sqlite"));
  let sessionId;
  try {
    db.start("PDF handoff");
    sessionId = db.snapshot("").active.id;
    const id = randomUUID();
    db.addNote({ id, sessionId, body: "Keep both flagged rows", imageId: image.id }, image);
    db.finish(sessionId);
    db.editNote({ id, expectedUpdatedAt: db.note(id).updatedAt, body: "The ship-by date was blank" });
  } finally { db.close(); }

  const output = join(profile, "exports");
  await mkdir(output);
  const destination = join(output, "handoff.pdf");
  const packaged = process.env.SESSION_TAPE_PACKAGED_EXECUTABLE;
  app = await _electron.launch({ executablePath: packaged || require("electron"),
    args: [...(packaged ? [] : [join(__dirname, "../..")]), "--user-data-dir=" + profile] });
  const page = await app.firstWindow();
  page.setDefaultTimeout(10000);
  await app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = async (parent, options) => {
      if (!parent.webContents.getURL().endsWith("?view=archive") || options.defaultPath !== "session-report.pdf" ||
          options.filters[0].extensions[0] !== "pdf" || !options.properties.includes("showOverwriteConfirmation")) {
        throw new Error("Unexpected PDF save dialog");
      }
      return { canceled: false, filePath };
    };
  }, destination);
  const open = page.getByRole("button", { name: "Export session report…" });
  const modal = page.getByRole("dialog", { name: "Export session report" });
  const pdf = modal.getByRole("button", { name: "Save PDF…" });
  const zip = modal.getByRole("button", { name: "Save ZIP…" });
  const images = modal.getByLabel("Include images");
  const saved = page.getByText("Saved handoff.pdf.", { exact: true });
  await page.locator("#session-filter").selectOption(sessionId);
  await open.press("Enter");
  await modal.getByText("1 image omitted. Captions are included.").waitFor();
  await zip.focus();
  await page.keyboard.press("Tab");
  assert.ok(await pdf.evaluate(button => button === document.activeElement));
  await page.keyboard.press("Enter");
  await saved.waitFor();
  const previous = await readFile(destination);
  assert.match(previous.toString("latin1"), /^%PDF-/);
  assert.doesNotMatch(previous.toString("latin1"), /\/Subtype \/Image\b/);

  await open.press("Enter");
  await images.check();
  const late = await page.evaluate(id => window.sessionTape.addLateNote({ sessionId: id,
    id: crypto.randomUUID(), body: "Reviewed again after preview" }), sessionId);
  assert.ok(late.ok);
  await pdf.press("Enter");
  await modal.getByText("This session changed. Review the updated report before saving.").waitFor();
  assert.ok(await images.isChecked());
  await app.evaluate(({ dialog }) => {
    const choose = dialog.showSaveDialog;
    const opened = Promise.withResolvers();
    const choice = Promise.withResolvers();
    dialog.cancelTestPicker = async () => {
      await opened.promise;
      choice.resolve({ canceled: true, filePath: "" });
    };
    dialog.showSaveDialog = () => {
      dialog.showSaveDialog = choose;
      opened.resolve();
      return choice.promise;
    };
  });
  await pdf.press("Enter");
  await modal.getByText("Saving report…").waitFor();
  assert.ok(await pdf.isDisabled() && await zip.isDisabled() && await images.isDisabled());
  await page.keyboard.press("Escape");
  assert.ok(await modal.isVisible());
  await app.evaluate(({ dialog }) => dialog.cancelTestPicker());
  await modal.getByText("Save canceled.").waitFor();
  assert.ok(await pdf.evaluate(button => button === document.activeElement));

  async function assertPriorFile() {
    assert.deepEqual(await readFile(destination), previous);
    assert.deepEqual(await readdir(output), ["handoff.pdf"]);
  }
  await assertPriorFile();
  // Fault only the next staging file. Drive the real print, IPC and filesystem paths.
  await app.evaluate(() => {
    const fs = process.getBuiltinModule("node:fs/promises");
    const open = fs.open;
    fs.open = async (...args) => {
      const file = await open(...args);
      if (String(args[0]).endsWith(".tmp") && args[1] === "wx") {
        fs.open = open;
        const write = file.writeFile.bind(file);
        file.writeFile = bytes => write(bytes.subarray(0, 32));
      }
      return file;
    };
  });
  await pdf.press("Enter");
  await modal.getByText("The complete PDF could not be written. Check free space and try again.").waitFor();
  await assertPriorFile();
  await page.keyboard.press("Enter");
  await saved.waitFor();
  const replacement = await readFile(destination);
  const contents = replacement.toString("latin1");
  assert.notDeepEqual(replacement, previous);
  assert.match(contents, /^%PDF-/);
  assert.match(contents, /\/Subtype \/Image\b/);
  assert.match(contents, /\/Dest \/?\(?event-2\b/);
  assert.match(contents, /%%EOF\s*$/);
  assert.deepEqual(await readdir(output), ["handoff.pdf"]);
  assert.ok(await open.evaluate(button => button === document.activeElement));
});
