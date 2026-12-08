const sharp = require("sharp");
const { prepareImage } = require("../../dist/note-image.js");
const { Store } = require("../../dist/store.js");

async function createFixture(database) {
  const image = await prepareImage(await sharp({
    create: { width: 8, height: 8, channels: 3, background: "#fa0" },
  }).png().toBuffer());
  const db = new Store(database);
  let rare, historical, lastSession;
  try {
    for (let batch = 0; batch < 100; batch++) {
      const title = "CSV audit " + batch;
      db.start(title);
      const sessionId = db.snapshot("").active.id;
      lastSession = sessionId;
      for (let row = 0; row < 100; row++) {
        const id = "61000000-0000-4000-8000-" + String(batch * 100 + row).padStart(12, "0");
        let body = `Reviewed order ${row} for batch ${batch}`;
        if (batch === 0 && row === 0) {
          historical = { sessionId, title, id, sequence: 2, body: "historicalcaption" };
          db.addNote({ sessionId, id, body: historical.body, imageId: image.id }, image);
          db.editNote({ id, body, expectedUpdatedAt: db.note(id).updatedAt });
        } else {
          if (batch === 80 && row === 60) {
            body += " zebracase";
            rare = { sessionId, title, id, sequence: row + 2, body };
          }
          db.addNote({ sessionId, id, body });
        }
      }
      db.finish(sessionId);
    }
  } finally { db.close(); }
  return [
    { name: "Common word", query: { search: "Reviewed" }, count: 10000 },
    { name: "Rare word", query: { search: "zebracase" }, count: 1, target: rare },
    { name: "Historical caption", query: { search: "historicalcaption", type: "caption" }, count: 1, target: historical },
    { name: "One session, text notes", query: { search: "Reviewed", sessionId: lastSession, type: "note" }, count: 100 },
  ];
}

module.exports = { createFixture };
