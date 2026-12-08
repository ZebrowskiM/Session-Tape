const assert = require("node:assert/strict");
const { join } = require("node:path");
const { _electron } = require("playwright-core");

// Run in the renderer so Playwright transport time is outside the sample.
function measureVisible({ query, count }) {
  const input = document.getElementById("search");
  const list = document.getElementById("notes");
  const label = document.getElementById("result-count");
  const expected = count + (count === 1 ? " result" : " results");
  return new Promise((resolve, reject) => {
    const observer = new MutationObserver(() => {
      if (label.textContent !== expected || list.children.length !== Math.min(10, count)) return;
      observer.disconnect();
      requestAnimationFrame(() => requestAnimationFrame(() => {
        clearTimeout(timer);
        resolve(performance.now() - start);
      }));
    });
    const timer = setTimeout(() => {
      observer.disconnect();
      reject(new Error(`Timed out waiting for ${expected} for "${query.search}". Saw "${label.textContent}".`));
    }, 30000);
    observer.observe(list, { childList: true });
    input.value = query.search;
    const start = performance.now();
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function measureDesktop(profile, scenario, runs) {
  const packaged = process.env.SESSION_TAPE_PACKAGED_EXECUTABLE;
  const app = await _electron.launch({ executablePath: packaged || require("electron"),
    args: [...(packaged ? [] : [join(__dirname, "../..")]), "--user-data-dir=" + profile] });
  try {
    const archive = await app.firstWindow();
    archive.setDefaultTimeout(30000);
    await archive.getByText("10000 results", { exact: true }).waitFor();
    const { query, target } = scenario;
    if (query.sessionId) await archive.locator("#session-filter").selectOption(query.sessionId);
    if (query.type) await archive.locator("#entry-type").selectOption(query.type);
    const samples = [];
    for (let i = 0; i < runs; i++) {
      await archive.locator("#search").fill("absentsentinel");
      await archive.getByText("0 results", { exact: true }).waitFor();
      samples.push(await archive.evaluate(measureVisible, scenario));
    }
    if (target) {
      await archive.locator(`#notes [id="open-${target.id}"]`).press("Enter");
      await archive.waitForFunction(body => document.querySelector("#timeline-entry").textContent === body, target.body);
      assert.equal(await archive.locator("#timeline-heading").innerText(), "Session timeline · " + target.title);
      const marker = await archive.locator('#timeline-markers [aria-current="step"]').getAttribute("aria-label");
      assert.equal(marker.split(",")[0], "Event " + target.sequence);
    }
    const runtime = await app.evaluate(({ app }) => ({
      appVersion: app.getVersion(), electron: process.versions.electron, sqlite: process.versions.sqlite,
      build: app.isPackaged ? "packaged" : "development",
    }));
    return { samples, runtime };
  } finally { await app.close(); }
}

module.exports = { measureDesktop };
