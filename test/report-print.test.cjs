const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { Store } = require("../dist/store.js");
const { renderMarkdownReport } = require("../dist/report-markdown.mjs");
const { renderPrintDocument } = require("../dist/report-print.js");

test("the print document keeps note markup literal and maps corrections to the same events as Markdown", t => {
  const store = new Store(":memory:");
  t.after(() => store.close());
  store.start('CSV <handoff> & "decisions"');
  const sessionId = store.snapshot("").active.id;
  const ids = [randomUUID(), randomUUID()];
  for (const id of ids) store.addNote({ sessionId, id, body: 'Same text\n<img src="remote.png">' });
  store.finish(sessionId);
  for (const id of [...ids].reverse()) {
    store.editNote({ id, body: "Corrected field", reason: "A & B </p>", expectedUpdatedAt: store.note(id).updatedAt });
  }
  const report = store.reportSnapshot(sessionId);
  const { html, assets } = renderPrintDocument(report, false);
  const { markdown } = renderMarkdownReport(report, { includeImages: false });
  assert.deepEqual(assets, []);
  assert.ok(html.includes("CSV &lt;handoff&gt; &amp; &quot;decisions&quot;"));
  assert.ok(html.includes("Same text\n&lt;img src=&quot;remote.png&quot;&gt;"));
  assert.ok(html.includes("A &amp; B &lt;/p&gt;"));
  assert.doesNotMatch(html, /<img\b/);
  const [original, amendments] = html.split("<h2>Amendments after finish</h2>");
  assert.ok(!original.includes("Corrected field"));
  assert.ok(amendments.includes("Corrected field"));
  const destinations = [...amendments.matchAll(/href="#(event-\d+)"/g)].map(m => m[1]);
  assert.deepEqual(destinations, ["event-3", "event-2"]);
  assert.deepEqual(destinations, [...markdown.matchAll(/\]\(#(event-\d+)\)/g)].map(m => m[1]));
  for (const event of report.originalEvents) assert.ok(original.includes(`id="event-${event.sequence}"`));
  for (const event of [...report.originalEvents, ...report.amendments]) {
    assert.ok(html.includes(event.id));
    const timestamp = markdown.split("\n").find(line => line.startsWith("UTC " + event.occurredAt));
    assert.ok(timestamp && html.includes(timestamp));
  }
  for (const line of markdown.split("\n").filter(line => line.startsWith("- "))) {
    assert.ok(html.includes("<li>" + line.slice(2) + "</li>"));
  }
});
