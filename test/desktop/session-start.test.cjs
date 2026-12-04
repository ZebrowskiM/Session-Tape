const test = require("node:test");
const assert = require("node:assert/strict");
const { mkdtemp, rm } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { _electron: electron } = require("playwright-core");

test("the desktop archive opens and starting a session makes it active", async t => {
  const profile = await mkdtemp(join(tmpdir(), "session-tape-start-smoke-"));
  let app;
  t.after(async () => {
    if (app) await app.close();
    await rm(profile, { recursive: true, force: true, maxRetries: 3 });
  });

  const packaged = process.env.SESSION_TAPE_PACKAGED_EXECUTABLE;
  app = await electron.launch({
    executablePath: packaged || require("electron"),
    args: [...(packaged ? [] : [join(__dirname, "../..")]), "--user-data-dir=" + profile],
    timeout: 30_000,
  });

  const archive = await app.firstWindow({ timeout: 15_000 });
  archive.setDefaultTimeout(10_000);
  await archive.locator("#start-form").waitFor({ state: "visible" });

  const title = "Linux Electron startup smoke test";
  await archive.locator("#title").fill(title);
  await archive.getByRole("button", { name: "Start", exact: true }).click();

  await archive.waitForFunction(expected => document.querySelector("#session-name")?.textContent === expected, title);
  await archive.locator("#start-form").waitFor({ state: "hidden" });
  await archive.locator("#note-form").waitFor({ state: "visible" });

  const snapshot = await archive.evaluate(async () => {
    const result = await window.sessionTape.snapshot("");
    if (!result.ok) throw new Error(result.error);
    return result.value.active;
  });
  assert.ok(snapshot, "the archive should report an active session");
  assert.equal(snapshot.title, title);
  assert.equal(snapshot.phase, "focus");
});
