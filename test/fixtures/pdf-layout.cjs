const crypto = require("node:crypto");
const { join } = require("node:path");
const sharp = require("sharp");
const { prepareImage } = require("../../dist/note-image.js");
const { Store } = require("../../dist/store.js");

async function csvLayoutFixture(t) {
  const snip = join(__dirname, "../../examples/csv-handoff/assets/snip-orders-preview.svg");
  const image = await prepareImage(await sharp(snip).png().toBuffer());
  const decision = "48000000-0000-4000-8000-000000000002";
  const caption = "48000000-0000-4000-8000-000000000003";
  const started = Date.parse("2026-03-10T14:02:11Z");
  const store = new Store(":memory:", () => Date.now() - started);
  t.mock.timers.enable({ apis: ["Date"], now: started });
  const offset = t.mock.method(Date.prototype, "getTimezoneOffset", () => 0);
  try {
    // Only Start needs a generated ID. Pin it so the printed event IDs are stable.
    const uuid = t.mock.method(crypto, "randomUUID", () => "48000000-0000-4000-8000-000000000001", { times: 1 });
    store.start("CSV handoff — quarterly orders");
    uuid.mock.restore();
    const sessionId = store.snapshot("").active.id;
    const checks = Array.from({ length: 48 }, (_, i) =>
      `Check ${String(i + 1).padStart(2, "0")} · ORD-${2001 + i} matched the source row and import total.`);
    t.mock.timers.tick(12000);
    store.addNote({ sessionId, id: decision, body: [
      "Keep ORD-1042 and ORD-1047. Their order IDs and quantities match the source.",
      "Review labels: Café, Cafe\u0301, Αθήνα, 出荷日.",
      'The import log contains the literal text <img src="https://example.invalid/x">.',
      ...checks,
      "End of ledger. Both flagged orders stay in the handoff.",
    ].join("\n") });
    t.mock.timers.tick(6000);
    store.addNote({ sessionId, id: caption, imageId: image.id,
      body: "CSV preview. The delivery dates for both highlighted orders appear blank." }, image);
    t.mock.timers.tick(4000);
    store.finish(sessionId);

    t.mock.timers.setTime(Date.parse("2026-03-11T09:12:33Z"));
    store.editNote({ id: caption, expectedUpdatedAt: store.note(caption).updatedAt,
      body: "The blank field was the ship-by date.", reason: "Checked the CSV column heading." });
    t.mock.timers.tick(60000);
    store.editNote({ id: decision, expectedUpdatedAt: store.note(decision).updatedAt,
      body: "Keep both orders pending ship-by confirmation.", reason: "Added the condition from the reviewer." });
    return { snapshot: store.reportSnapshot(sessionId), image };
  } finally {
    offset.mock.restore();
    t.mock.timers.reset();
    store.close();
  }
}

module.exports = { csvLayoutFixture };
