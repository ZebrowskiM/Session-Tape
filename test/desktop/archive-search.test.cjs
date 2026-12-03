const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { mkdtemp, rm } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { _electron } = require("playwright-core");
const { Store } = require("../../dist/store.js");

test("archive search opens exact session and version targets by keyboard and restores results focus", async t => {
  const profile = await mkdtemp(join(tmpdir(), "st-search-ui-"));
  let app;
  t.after(async () => {
    if (app) await app.close();
    await rm(profile, { recursive: true, force: true, maxRetries: 3 });
  });
  const db = new Store(join(profile, "session-tape.sqlite"));
  const id = randomUUID(), activeId = randomUUID();
  let sessionId, activeSession, revisionId;
  try {
    db.start("Duplicate review");
    sessionId = db.snapshot("").active.id;
    for (let i = 0; i < 102; i++) db.addNote({ sessionId, id: randomUUID(), body: "Fixture " + i });
    db.addNote({ sessionId, id, body: "Reviewed café first" });
    db.editNote({ id, expectedUpdatedAt: db.note(id).updatedAt, body: "Reviewed café again" });
    revisionId = db.sessionEvents({ sessionId, afterSequence: 103 }).events.at(-1).id;
    db.finish(sessionId);
    db.start("Duplicate review");
    activeSession = db.snapshot("").active.id;
    db.addNote({ sessionId: activeSession, id: activeId, body: "Live original" });
    db.editNote({ id: activeId, expectedUpdatedAt: db.note(activeId).updatedAt, body: "Live current" });
  } finally { db.close(); }

  const packaged = process.env.SESSION_TAPE_PACKAGED_EXECUTABLE;
  app = await _electron.launch({ executablePath: packaged || require("electron"),
    args: [...(packaged ? [] : [join(__dirname, "../..")]), "--user-data-dir=" + profile] });
  const archive = await app.firstWindow();
  archive.setDefaultTimeout(10000);
  const search = archive.locator("#search"), back = archive.locator("#return-results");
  await archive.locator("#archive-view").selectOption("sessions");
  await search.fill("duplicate");
  await archive.getByText("2 results", { exact: true }).waitFor();
  await archive.locator("#session-filter").selectOption(sessionId);
  await archive.getByText("1 result", { exact: true }).waitFor();
  await archive.getByRole("button", { name: "Open session" }).press("Enter");
  await archive.waitForFunction(() => document.activeElement?.getAttribute("aria-current") === "step");
  assert.equal(await archive.locator("#timeline-markers button").count(), 106);
  assert.match(await archive.locator("#timeline-event").innerText(), /Start/);
  await back.press("Enter");
  await archive.waitForFunction(s => document.activeElement?.id === "open-" + s + ":start", sessionId);

  await archive.locator("#archive-view").selectOption("notes");
  await search.fill("cafe");
  await archive.getByText("Open a recorded version (2)").click();
  for (const [key, body] of [[revisionId, "Reviewed café again"], [id, "Reviewed café first"]]) {
    const button = archive.locator('[id="open-' + key + '"]');
    await button.press("Enter");
    await archive.waitForFunction(text => document.querySelector("#timeline-entry").textContent === text, body);
    assert.equal(await archive.locator("#timeline-markers [aria-current]").getAttribute("aria-label").then(s => s.split(",")[0]),
      key === id ? "Event 104" : "Event 105");
    await back.press("Enter");
    await archive.waitForFunction(key => document.activeElement?.id === "open-" + key, key);
  }
  await search.fill("Fixture");
  await archive.getByText("Page 1 of 11").waitFor();
  const first = await archive.locator('#notes button[id^="open-"]').evaluateAll(nodes => nodes.map(n => n.id));
  await archive.getByRole("button", { name: "Next page" }).press("Enter");
  await archive.getByText("Page 2 of 11").waitFor();
  assert.ok((await archive.locator('#notes button[id^="open-"]').evaluateAll(nodes => nodes.map(n => n.id))).every(id => !first.includes(id)));
  await archive.getByRole("button", { name: "Previous page" }).press("Enter");
  await archive.getByText("Page 1 of 11").waitFor();
  assert.deepEqual(await archive.locator('#notes button[id^="open-"]').evaluateAll(nodes => nodes.map(n => n.id)), first);
  await archive.locator("#page-size").selectOption("100");
  await archive.getByText("Page 1 of 2").waitFor();
  await archive.locator("#entry-type").selectOption("caption");
  await archive.getByText("No matching notes.").waitFor();

  await archive.locator("#entry-type").selectOption("all");
  await archive.locator("#session-filter").selectOption(activeSession);
  await search.fill("live original");
  await archive.getByRole("button", { name: "Open note" }).press("Enter");
  await archive.locator("#search-detail").waitFor();
  assert.equal(await archive.locator("#detail-body").innerText(), "Live original");
  await archive.locator("#search-detail").press("Escape");
  await archive.waitForFunction(key => document.activeElement?.id === "open-" + key, activeId);
  await archive.getByRole("button", { name: "Edit", exact: true }).click();
  await archive.locator("#edit-body").fill("Unsaved local wording");
  await archive.evaluate(async () => window.sessionTape.rebuildSearch());
  assert.equal(await archive.locator("#edit-body").inputValue(), "Unsaved local wording");
  await archive.getByRole("button", { name: "Cancel", exact: true }).click();
  await archive.locator("#archive summary").filter({ hasText: "Search index" }).click();
  await archive.getByRole("button", { name: "Rebuild search index" }).click();
  await archive.getByText("Search index rebuilt.").waitFor();
  await archive.getByRole("button", { name: "Open note" }).waitFor();
});
