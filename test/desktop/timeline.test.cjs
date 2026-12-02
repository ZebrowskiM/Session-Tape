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

async function seed(profile) {
  let ms = 0;
  const store = new Store(join(profile, "session-tape.sqlite"), () => ms);
  try {
    store.start("Finished review");
    const sessionId = store.snapshot("").active.id;
    for (let i = 0; i < 100; i++) {
      ms = i + 1;
      store.addNote({ sessionId, id: randomUUID(), body: "Early entry " + i });
    }
    ms = 1000;
    const id = randomUUID();
    const image = await prepareImage(await sharp({ create: {
      width: 24, height: 12, channels: 3, background: "#ffaa00",
    } }).png().toBuffer());
    store.addNote({ sessionId, id, body: "Original highlight", imageId: image.id }, image);
    store.changePhase({ sessionId, expectedSequence: 1, phase: "paused" });
    ms = 2000;
    store.changePhase({ sessionId, expectedSequence: store.snapshot("").active.phaseSequence, phase: "focus" });
    ms = 3000;
    store.startBreak({ sessionId, expectedSequence: store.snapshot("").active.phaseSequence, minutes: 5 });
    ms = 5000;
    store.finish(sessionId);
    store.editNote({ id, expectedUpdatedAt: store.note(id).updatedAt, body: "Revised after finish" });
    store.start("Another recording");
    return { sessionId, id, activeId: store.snapshot("").active.id };
  } finally { store.close(); }
}

test("a finished session replays all event pages with exact keyboard markers and separate later edits", async t => {
  const profile = await mkdtemp(join(tmpdir(), "session-tape-replay-"));
  let app;
  t.after(async () => {
    if (app) await app.close();
    await rm(profile, { recursive: true, force: true, maxRetries: 3 });
  });
  const { sessionId, id, activeId } = await seed(profile);
  async function open() {
    const packaged = process.env.SESSION_TAPE_PACKAGED_EXECUTABLE;
    app = await _electron.launch({
      executablePath: packaged || require("electron"),
      args: [...(packaged ? [] : [join(__dirname, "../..")]), "--user-data-dir=" + profile],
    });
    const archive = await app.firstWindow();
    archive.setDefaultTimeout(10000);
    await archive.locator("#session-filter").selectOption(sessionId);
    await archive.locator("#timeline-player").waitFor();
    return archive;
  }
  let archive = await open();
  const markers = archive.locator("#timeline-markers button");
  assert.equal(await markers.count(), 107);
  assert.equal(await archive.locator("#timeline-seek").getAttribute("max"), "5000");
  const image = markers.nth(101);
  await image.focus();
  await image.press("Enter");
  assert.equal(await image.getAttribute("aria-current"), "step");
  assert.equal(await archive.locator("#timeline-entry").innerText(), "Original highlight");
  await image.press("ArrowRight");
  assert.match(await archive.locator("#timeline-event").innerText(), /Paused/);
  assert.equal(await archive.locator("#timeline-entry").innerText(), "Original highlight");
  await archive.locator("#timeline-image").click();
  await archive.waitForFunction(() => document.querySelector("#full-image").naturalWidth === 24);
  await archive.getByRole("button", { name: "Close image" }).click();

  // A timestamp seek settles on the last sequence at that elapsed time.
  await archive.locator("#timeline-seek").fill("999");
  await archive.locator("#timeline-seek").press("ArrowRight");
  assert.equal(await markers.nth(102).getAttribute("aria-current"), "step");
  await archive.locator("#timeline-seek").fill("3000");
  assert.match(await archive.locator("#timeline-event").innerText(), /Break/);
  assert.equal(await archive.locator("#timeline-entry").innerText(), "Original highlight");
  await archive.locator("#timeline-speed").selectOption("5");
  await archive.locator("#timeline-play").click();
  await archive.locator("#timeline-speed").selectOption("20");
  await archive.waitForFunction(() => document.querySelector("#timeline-seek").value === "5000");
  assert.equal(await archive.locator("#timeline-play").innerText(), "Play");
  await archive.locator("#timeline-restart").click();
  assert.equal(await markers.first().getAttribute("aria-current"), "step");
  await archive.locator("#timeline-later summary").click();
  assert.match(await archive.locator("#timeline-later").innerText(), /Revised after finish/);
  await archive.getByRole("button", { name: "Go to original entry" }).click();
  assert.equal(await image.getAttribute("aria-current"), "step");
  assert.equal(await archive.locator("#timeline-entry").innerText(), "Original highlight");

  // An archive notification must append a new late edit without resetting the selected marker.
  const result = await archive.evaluate(async id => {
    const latest = await window.sessionTape.note(id);
    return window.sessionTape.editNote({ id, expectedUpdatedAt: latest.value.updatedAt, body: "Second correction" });
  }, id);
  assert.equal(result.ok, true);
  await archive.locator("#timeline-later").getByText("Second correction").waitFor();
  assert.equal(await markers.count(), 107);
  assert.equal(await image.getAttribute("aria-current"), "step");
  await archive.locator("#session-filter").selectOption(activeId);
  await archive.locator("#timeline-player").waitFor({ state: "hidden" });
  await app.close();
  app = undefined;
  archive = await open();
  assert.equal(await archive.locator("#timeline-markers button").count(), 107);
  assert.equal(await archive.locator("#timeline-later li").count(), 2);
  await archive.locator("#timeline-markers button").nth(101).click();
  assert.equal(await archive.locator("#timeline-entry").innerText(), "Original highlight");
});
