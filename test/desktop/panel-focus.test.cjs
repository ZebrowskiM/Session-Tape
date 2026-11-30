const assert = require("node:assert/strict");
const { mkdtemp, rm } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const test = require("node:test");
const { _electron: electron } = require("playwright-core");

async function assertDraft(note, text, caret) {
  const state = await note.evaluate(field => ({
    focused: document.hasFocus() && document.activeElement === field,
    text: field.value,
    selection: [field.selectionStart, field.selectionEnd],
  }));
  assert.deepEqual(state, { focused: true, text, selection: [caret, caret] });
}

test("the panel keeps keyboard focus and the insertion point through a break tick and expiry", async () => {
  const profile = await mkdtemp(join(tmpdir(), "session-tape-panel-"));
  let app;
  try {
    app = await electron.launch({
      executablePath: require("electron"),
      args: [join(__dirname, "../.."), "--user-data-dir=" + profile],
      timeout: 30_000,
    });
    const archive = await app.firstWindow({ timeout: 15_000 });
    archive.setDefaultTimeout(10_000);
    await archive.locator("#title").fill("Keyboard review");
    await archive.getByRole("button", { name: "Start", exact: true }).click();
    await archive.locator("#session-name").waitFor();

    const [panel] = await Promise.all([
      app.waitForEvent("window", { timeout: 10_000 }),
      archive.getByRole("button", { name: "Open panel" }).click(),
    ]);
    panel.setDefaultTimeout(10_000);
    await panel.locator("#break-length").selectOption("custom");
    await panel.getByRole("spinbutton", { name: "Custom break in minutes" }).fill("1");
    await panel.getByRole("button", { name: "Start break" }).click();
    const countdown = panel.getByRole("timer");
    await countdown.waitFor();

    const note = panel.getByRole("textbox", { name: "Quick note" });
    await note.click();
    await panel.keyboard.type("Keep rows.");
    await panel.keyboard.press("ArrowLeft");
    const beforeTick = await countdown.innerText();
    await panel.waitForFunction(before => {
      const timer = document.getElementById("countdown");
      return !timer.hidden && timer.textContent !== before;
    }, beforeTick);
    await assertDraft(note, "Keep rows.", "Keep rows".length);

    // Send keys to the currently focused control. A locator action could refocus
    // the editor and mask the regression this test is intended to catch.
    await panel.keyboard.type(" 12");
    await panel.locator("#phase-name").getByText("Focus", { exact: true }).waitFor({ timeout: 75_000 });
    await assertDraft(note, "Keep rows 12.", "Keep rows 12".length);
    await panel.keyboard.type(" and 19");
    await panel.keyboard.press(process.platform === "darwin" ? "Meta+Enter" : "Control+Enter");

    const saved = "Keep rows 12 and 19.";
    await archive.locator("#notes").getByText(saved, { exact: true }).waitFor();
    assert.deepEqual(await archive.locator("#notes .note-text").allTextContents(), [saved]);
    await panel.getByText("Note saved.", { exact: true }).waitFor();
    assert.equal(await note.inputValue(), "");
  } finally {
    if (app) await app.close();
    await rm(profile, { recursive: true, force: true, maxRetries: 3 });
  }
});
