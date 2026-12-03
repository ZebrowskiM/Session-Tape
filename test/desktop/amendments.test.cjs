const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { mkdtemp, rm } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { _electron } = require("playwright-core");
const sharp = require("sharp");
const { Store } = require("../../dist/store.js");
const { prepareImage } = require("../../dist/note-image.js");

test("correct a snip twice, add a late note, and find and open each change after relaunch", async t => {
  const profile = await mkdtemp(join(tmpdir(), "session-tape-amendments-"));
  let app;
  t.after(async () => {
    if (app) await app.close();
    await rm(profile, { recursive: true, force: true, maxRetries: 3 });
  });
  const id = randomUUID();
  let sessionId;
  const image = await prepareImage(await sharp({ create: {
    width: 24, height: 12, channels: 3, background: "#ffaa00",
  } }).png().toBuffer());
  const store = new Store(join(profile, "session-tape.sqlite"));
  const original = "Both order numbers are blank";
  try {
    t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2024-01-08T18:00:00Z") });
    store.start("Monday CSV review");
    sessionId = store.snapshot("").active.id;
    store.addNote({ sessionId, id, imageId: image.id, body: original }, image);
    store.finish(sessionId);
  } finally { t.mock.timers.reset(); store.close(); }

  async function launch() {
    const packaged = process.env.SESSION_TAPE_PACKAGED_EXECUTABLE;
    app = await _electron.launch({
      executablePath: packaged || require("electron"),
      args: [...(packaged ? [] : [join(__dirname, "../..")]), "--user-data-dir=" + profile],
    });
    const archive = await app.firstWindow();
    archive.setDefaultTimeout(10000);
    return archive;
  }
  let archive = await launch();
  const changes = [
    ["The dates are blank", "Checked the original CSV"],
    ["The delivery dates are blank", "Compared column headers"],
    ["Both orders shipped", "Confirmed with support"],
  ];
  for (const [body, reason] of changes.slice(0, 2)) {
    await archive.getByRole("button", { name: "Correct caption" }).click();
    await archive.getByLabel("Note text").fill(body);
    await archive.getByLabel("Reason (optional)").fill(reason);
    await archive.getByRole("button", { name: "Save correction" }).click();
    await archive.locator("#edit-dialog").waitFor({ state: "hidden" });
    await archive.locator("#notes > li").filter({ has: archive.getByRole("button", { name: "Correct caption" }) }).locator(":scope > .note-text").filter({ hasText: body }).waitFor();
  }
  await archive.locator("#session-filter").selectOption(sessionId);
  await archive.getByRole("button", { name: "Add late note" }).click();
  await archive.getByLabel("Note text").fill(changes[2][0]);
  await archive.getByLabel("Reason (optional)").fill(changes[2][1]);
  await archive.getByRole("button", { name: "Save late note" }).click();
  await archive.locator("#edit-dialog").waitFor({ state: "hidden" });
  await app.close();
  app = undefined;

  archive = await launch();
  const events = await archive.evaluate(async sessionId => {
    const result = await window.sessionTape.sessionEvents({ sessionId });
    if (!result.ok) throw new Error(result.error);
    return result.value.events.slice(3);
  }, sessionId);
  assert.equal(events.length, 3);
  await archive.getByLabel("Show", { exact: true }).selectOption("amendments");
  await archive.locator("#date-to").fill("2024-01-08");
  await archive.getByText("No matching changes after finish.").waitFor();
  for (const [index, event] of events.entries()) {
    // Use this specific change's capture day so the test also works across midnight.
    const day = new Date(Date.parse(event.occurredAt) + event.utcOffsetMinutes * 60000).toISOString().slice(0, 10);
    await archive.locator("#date-to").fill(day);
    await archive.locator("#date-from").fill(day);
    await archive.locator("#session-filter").selectOption("");
    const [body, reason] = changes[index];
    await archive.locator("#search").fill(reason);
    const result = archive.locator("#notes > li");
    await result.getByText(body, { exact: true }).waitFor();
    assert.equal(await result.count(), 1);
    await result.getByRole("button", { name: index < 2 ? "Open correction" : "Open late note" }).click();
    await archive.waitForFunction(id => document.activeElement?.id === "change-" + id, event.id);
    const hit = archive.locator("#timeline-later li:focus");
    assert.equal(await hit.locator("time").getAttribute("datetime"), event.occurredAt);
    assert.match(await hit.innerText(), new RegExp(reason));
    assert.equal(await archive.locator("#timeline-markers button").count(), 3);
    const jump = hit.getByRole("button", { name: "Go to original entry" });
    if (index < 2) {
      assert.match(await hit.innerText(), new RegExp(original));
      await jump.click();
      assert.equal(await archive.locator("#timeline-entry").innerText(), original);
      await archive.locator("#timeline-image").click();
      await archive.waitForFunction(() => document.getElementById("full-image").naturalWidth === 24);
      await archive.getByRole("button", { name: "Close image" }).click();
    } else {
      assert.equal(await jump.count(), 0);
    }
  }
});
