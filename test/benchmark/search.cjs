const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { mkdtempSync, rmSync, statSync } = require("node:fs");
const { cpus, release, tmpdir, totalmem } = require("node:os");
const { join } = require("node:path");
const { parseArgs } = require("node:util");
const { Store } = require("../../dist/store.js");
const { createFixture } = require("./search-fixture.cjs");
const { measureDesktop } = require("./search-desktop.cjs");

const runs = 11;

function summarize([first, ...repeats]) {
  repeats.sort((a, b) => a - b);
  const round = value => Number(value.toFixed(1));
  const middle = (repeats[Math.floor((repeats.length - 1) / 2)] + repeats[Math.floor(repeats.length / 2)]) / 2;
  return { first: round(first), median: round(middle), max: round(repeats.at(-1)) };
}

function storeTimes(database, { query, count, target }) {
  const samples = [];
  const db = new Store(database);
  try {
    for (let i = 0; i < runs; i++) {
      const start = performance.now();
      const page = db.snapshot({ view: "entries", pageSize: 10, ...query }).searchPage;
      samples.push(performance.now() - start);
      assert.equal(page.total, count, query.search);
      assert.equal(page.hits.length, Math.min(count, 10));
      if (query.sessionId) {
        for (const hit of page.hits) {
          assert.ok(hit.events.every(event => event.sessionId === query.sessionId && event.kind === query.type));
        }
      }
      if (target) {
        const [event] = page.hits[0].events;
        assert.equal(page.hits[0].events.length, 1);
        assert.equal(event.id, target.id);
        assert.equal(event.sessionId, target.sessionId);
        assert.equal(event.sequence, target.sequence);
        assert.equal(event.body, target.body);
      }
    }
  } finally { db.close(); }
  return summarize(samples);
}

async function main() {
  const { values } = parseArgs({ options: {
    "store-only": { type: "boolean" }, "keep-profile": { type: "boolean" },
  } });
  const profile = mkdtempSync(join(tmpdir(), "session-tape-search-"));
  try {
    const database = join(profile, "session-tape.sqlite");
    const scenarios = await createFixture(database);
    const revision = spawnSync("git", ["describe", "--always", "--dirty"], { cwd: __dirname, encoding: "utf8" });
    const result = {
      checkout: revision.status === 0 ? revision.stdout.trim() : "unavailable",
      os: `${process.platform} ${release()} ${process.arch}`, cpu: cpus()[0].model,
      logicalCpus: cpus().length, memoryGiB: Number((totalmem() / 2 ** 30).toFixed(1)),
      node: process.version, sqlite: process.versions.sqlite, archiveBytes: statSync(database).size,
      warmRepeats: runs - 1, pageSize: 10, queries: [],
    };
    for (const scenario of scenarios) {
      const row = { name: scenario.name, matches: scenario.count, storeMs: storeTimes(database, scenario) };
      if (!values["store-only"]) {
        const { samples, runtime } = await measureDesktop(profile, scenario, runs);
        result.desktop = runtime;
        row.visibleMs = summarize(samples);
      }
      result.queries.push(row);
    }
    console.log(JSON.stringify(result, null, 2));
  } finally {
    if (values["keep-profile"]) console.error("Generated profile:", profile);
    else rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
