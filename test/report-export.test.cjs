const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { saveReport } = require("../dist/report-export.js");

test("PDF publication preserves the prior bytes and permits retry after open, flush or replacement fails", async t => {
  const dir = await fs.mkdtemp(join(tmpdir(), "st-report-publish-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const filePath = join(dir, "handoff.PDF");
  const before = Buffer.from("previous exported bytes");
  const after = Buffer.from("replacement bytes");
  const db = { reportSnapshot: () => ({ counts: { originalEvents: 2, amendments: 0 } }) };
  const save = () => saveReport(db, { includeImages: false, expectedEventCount: 2 }, ".pdf",
    async () => ({ canceled: false, filePath }), file => file.writeFile(after));
  await fs.writeFile(filePath, before);
  for (const [operation, code] of [["open", "EACCES"], ["sync", "ENOSPC"], ["rename", "EPERM"]]) {
    await t.test(operation + " fails with " + code, async t => {
      const fail = async () => { throw Object.assign(new Error(code), { code }); };
      if (operation === "sync") {
        const open = fs.open;
        t.mock.method(fs, "open", async (...args) => {
          const file = await open(...args);
          t.mock.method(file, "sync", fail);
          return file;
        });
      } else {
        t.mock.method(fs, operation, fail);
      }
      await assert.rejects(save(), code === "ENOSPC" ? /enough space/ : /writable folder/);
      assert.deepEqual(await fs.readFile(filePath), before);
      assert.deepEqual(await fs.readdir(dir), ["handoff.PDF"]);
    });
  }
  assert.deepEqual(await save(), { status: "saved", fileName: "handoff.PDF" });
  assert.deepEqual(await fs.readFile(filePath), after);
  assert.deepEqual(await fs.readdir(dir), ["handoff.PDF"]);
});
