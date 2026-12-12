const test = require("node:test");
const assert = require("node:assert/strict");
const { mkdtemp, rm, writeFile } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { _electron } = require("playwright-core");
const { checkPdfLayout, missingPopplerTools } = require("../fixtures/check-pdf-layout.cjs");
const { csvLayoutFixture } = require("../fixtures/pdf-layout.cjs");

test("the hidden print window produces paginated PDFs with internal links and optional verified images", async t => {
  const profile = await mkdtemp(join(tmpdir(), "st-report-pdf-"));
  let app;
  t.after(async () => {
    try {
      if (app) {
        const stop = setTimeout(() => app.process().kill("SIGKILL"), 5000);
        try { await app.close(); } finally { clearTimeout(stop); }
      }
    } finally { await rm(profile, { recursive: true, force: true, maxRetries: 3 }); }
  });

  const { snapshot, image } = await csvLayoutFixture(t);

  const packaged = process.env.SESSION_TAPE_PACKAGED_EXECUTABLE;
  app = await _electron.launch({ executablePath: packaged || require("electron"),
    args: [...(packaged ? [] : [join(__dirname, "../..")]), "--user-data-dir=" + profile] });
  const archive = await app.firstWindow();
  await archive.locator("#start-form").waitFor({ state: "visible" });
  const result = await app.evaluate(async ({ app, BrowserWindow }, { snapshot, base64 }) => {
    const path = process.getBuiltinModule("node:path");
    const requireApp = process.getBuiltinModule("node:module").createRequire(path.join(app.getAppPath(), "package.json"));
    const { renderReportPdf } = requireApp("./dist/report-pdf.js");
    const before = BrowserWindow.getAllWindows().length;
    const windows = [];
    const record = (_event, win) => {
      const prefs = win.webContents.getLastWebPreferences();
      windows.push({ hidden: !win.isVisible(), sandbox: prefs.sandbox, isolated: prefs.contextIsolation,
        node: prefs.nodeIntegration, preload: Boolean(prefs.preload) });
    };
    app.on("browser-window-created", record);
    try {
      const bytes = Buffer.from(base64, "base64");
      const [included, omitted] = await Promise.all([
        renderReportPdf(snapshot, true, { noteImage: () => ({ bytes, mime: "image/png" }) }),
        renderReportPdf(snapshot, false, { noteImage() { throw Error("Unexpected image read"); } }),
      ]);
      let error;
      try { await renderReportPdf(snapshot, true, { noteImage: () => undefined }); }
      catch (cause) { error = cause.message; }
      return { included: included.toString("base64"), omitted: omitted.toString("base64"), error,
        windows, remaining: BrowserWindow.getAllWindows().length - before };
    } finally { app.off("browser-window-created", record); }
  }, { snapshot, base64: Buffer.from(image.bytes).toString("base64") });

  for (const encoded of [result.included, result.omitted]) {
    const pdf = Buffer.from(encoded, "base64").toString("latin1");
    assert.match(pdf, /^%PDF-/);
    assert.ok(Array.from(pdf.matchAll(/\/Type \/Page\b/g)).length >= 2);
    assert.match(pdf, /\/Subtype \/Link\b/);
    assert.match(pdf, /\/Dest \/?\(?event-2\b/);
    assert.match(pdf, /\/Dest \/?\(?event-3\b/);
  }
  assert.match(Buffer.from(result.included, "base64").toString("latin1"), /\/Subtype \/Image\b/);
  assert.doesNotMatch(Buffer.from(result.omitted, "base64").toString("latin1"), /\/Subtype \/Image\b/);
  assert.match(result.error, /image changed or is unavailable/);
  assert.deepEqual(result.windows, Array(3).fill({ hidden: true, sandbox: true, isolated: true, node: false, preload: false }));
  assert.equal(result.remaining, 0);
  const keep = process.argv.includes("--keep-pdfs");
  const directory = keep ? await mkdtemp(join(tmpdir(), "session-tape-layout-")) : profile;
  for (const variant of ["included", "omitted"]) {
    await writeFile(join(directory, variant + ".pdf"), Buffer.from(result[variant], "base64"));
  }
  if (keep) t.diagnostic("Layout PDFs: " + directory);
  const missing = missingPopplerTools();
  await t.test("printed ledger, image, corrections and link destinations survive pagination", {
    skip: missing.length ? "Install Poppler for layout inspection: " + missing.join(", ") : false,
  }, () => {
    checkPdfLayout(join(directory, "included.pdf"), true, profile);
    checkPdfLayout(join(directory, "omitted.pdf"), false, profile);
  });
});
