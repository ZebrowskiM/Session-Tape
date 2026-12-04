const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { readFileSync, readdirSync } = require("node:fs");
const { join, relative, sep } = require("node:path");

const root = join(__dirname, "../examples/backup-v1");
const read = path => readFileSync(join(root, path));
const json = path => JSON.parse(read(path));
const manifest = json("manifest.json");

test("the v1 example inventories the exact records and saved image bytes", () => {
  assert.equal(manifest.format, "session-tape-backup");
  assert.equal(manifest.formatVersion, 1);
  assert.equal(manifest.sourceSchemaVersion, 11);
  assert.deepEqual(manifest.scope, { kind: "archive" });
  const files = readdirSync(root, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile())
    .map(entry => relative(root, join(entry.parentPath, entry.name)).split(sep).join("/"));
  assert.deepEqual(files.sort(), ["manifest.json", ...manifest.members.map(m => m.path)].sort());

  for (const member of manifest.members) {
    const bytes = read(member.path);
    assert.equal(bytes.length, member.byteLength, member.path);
    assert.equal(createHash("sha256").update(bytes).digest("hex"), member.sha256, member.path);
  }

  const sessions = manifest.members.filter(m => m.sessionId);
  assert.deepEqual(sessions.map(m => m.path), ["sessions/1.json", "sessions/2.json"]);
  for (const member of sessions) {
    const record = json(member.path);
    assert.equal(record.session.id, member.sessionId);
    assert.ok(record.events.every(e => e.sessionId === member.sessionId));
  }

  const [attachment] = json(sessions[0].path).attachments;
  const [media] = manifest.members.filter(m => !m.sessionId);
  assert.equal(media.path, "media/" + attachment.sha256 + ".png");
  assert.equal(media.sha256, attachment.sha256);
  const png = read(media.path);
  assert.equal(png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
  assert.equal(attachment.mime, "image/png");
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [attachment.width, attachment.height]);
});

test("the CSV correction links to its original caption and the open session owns its draft and checkpoint", () => {
  const csv = json("sessions/1.json");
  const [start, original, decision, finish, correction] = csv.events;
  assert.deepEqual(csv.events.map(e => e.sequence), [1, 2, 3, 4, 5]);
  assert.equal(start.occurredAt, csv.session.startedAt);
  assert.equal(finish.occurredAt, csv.session.finishedAt);
  assert.equal(correction.payload.amendment.kind, "correction");
  assert.equal(correction.payload.amendment.originalEventId, original.id);
  assert.ok(correction.occurredAt > finish.occurredAt);
  assert.equal(correction.utcOffsetMinutes, -240);
  assert.equal(correction.elapsedMs, null);
  assert.equal(original.payload.imageId, csv.attachments[0].id);
  assert.equal(csv.attachments[0].noteId, original.payload.noteId);
  const caption = csv.notes.find(note => note.id === correction.payload.noteId);
  assert.equal(caption.id, original.payload.noteId);
  assert.equal(caption.body, "Ship-by dates were blank.");
  assert.equal(correction.payload.body, caption.body);
  assert.equal(caption.updatedAt, correction.occurredAt);
  assert.equal(original.payload.body, "Delivery date cells look blank.");
  assert.deepEqual(csv.noteVersions, [{ id: "1", noteId: caption.id, body: original.payload.body, savedAt: caption.createdAt }]);
  assert.equal(decision.payload.body, "Keep ORD-1042 and ORD-1047.");
  assert.equal(csv.draft, null);
  assert.equal(csv.checkpoint, null);

  const open = json("sessions/2.json");
  assert.notEqual(open.session.id, csv.session.id);
  assert.equal(open.session.finishedAt, null);
  assert.deepEqual(open.draft, { revision: 1, body: "Ask whether the two rows shipped." });
  const phase = open.events.find(e => e.sequence === open.checkpoint.phaseSequence);
  assert.equal(phase.kind, "session.started");
  assert.equal(open.checkpoint.source, "heartbeat");
  const observedMs = Date.parse(open.checkpoint.observedAt) - Date.parse(phase.occurredAt);
  assert.deepEqual([open.checkpoint.phaseMs, open.checkpoint.totalMs], [observedMs, observedMs]);
  assert.deepEqual(open.attachments, []);
});
