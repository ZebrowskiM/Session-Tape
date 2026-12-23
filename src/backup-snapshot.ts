import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { BackupPreview, BackupScope, ReportAttachment } from "./contracts";
import { InputError } from "./input-error";
import { readSessionEvents } from "./session-events";

export type { BackupScope } from "./contracts";

// Events are append-only. A draft may change without an event, so track its revision too.
// A heartbeat advances the clock but doesn't change which records the user agreed to include.
export function readBackupPreview(db: DatabaseSync, scope: BackupScope): BackupPreview {
  const sql = `SELECT s.id, s.title, s.finished_at, d.revision, d.body = '' AS cleared, c.phase_sequence,
    (SELECT max(sequence) FROM session_events WHERE session_id = s.id) AS last_event,
    (SELECT count(*) FROM notes WHERE session_id = s.id) AS notes,
    (SELECT count(*) FROM notes n JOIN note_images i ON i.note_id = n.id WHERE n.session_id = s.id) AS images
    FROM sessions s LEFT JOIN note_drafts d ON d.session_id = s.id
    LEFT JOIN session_checkpoints c ON c.session_id = s.id`;
  const rows = scope.kind === "session"
    ? db.prepare(sql + " WHERE s.id = ?").iterate(scope.sessionId)
    : db.prepare(sql + " ORDER BY s.id").iterate();
  const revision = createHash("sha256").update(JSON.stringify(scope));
  const preview: BackupPreview = {
    scope, revision: "", sessions: 0, notes: 0, images: 0, openSession: null, draft: "none", checkpoint: false,
  };
  for (const row of rows) {
    revision.update(JSON.stringify(row));
    preview.sessions++;
    preview.notes += Number(row.notes);
    preview.images += Number(row.images);
    if (row.finished_at === null) preview.openSession = row.title as string;
    if (row.revision !== null) preview.draft = row.cleared ? "cleared" : "text";
    if (row.phase_sequence !== null) preview.checkpoint = true;
  }
  if (scope.kind === "session" && !preview.sessions) throw new InputError("The selected session is unavailable for backup.");
  preview.revision = revision.digest("hex");
  return preview;
}

interface BackupMember {
  path: string;
  sessionId?: string;
  byteLength: number;
  sha256: string;
}

export interface BackupManifest {
  format: "session-tape-backup";
  formatVersion: 1;
  sourceSchemaVersion: number;
  scope: BackupScope;
  members: BackupMember[];
}

// Stage bytes synchronously. The caller can publish them once it has the complete manifest.
export type StageBackupMember = (path: string, bytes: Uint8Array) => undefined;

type Attachment = Omit<ReportAttachment, "byteLength">;

export function serializeBackup(db: DatabaseSync, scope: BackupScope, stage: StageBackupMember): BackupManifest {
  using members = backupMembers(db, scope);
  let item = members.next();
  while (!item.done) {
    stage(item.value.path, item.value.bytes);
    item = members.next();
  }
  return item.value;
}

// Store holds a single SQLite read transaction across every session and media member.
export function* backupMembers(db: DatabaseSync, scope: BackupScope):
    Generator<{ path: string; bytes: Uint8Array }, BackupManifest> {
  const schema = db.prepare("PRAGMA user_version").get()!;
  const header = "SELECT id, title, started_at AS startedAt, finished_at AS finishedAt FROM sessions";
  const sessions = scope.kind === "session"
    ? db.prepare(header + " WHERE id = ?").iterate(scope.sessionId)
    : db.prepare(header + " ORDER BY id").iterate();
  const notes = db.prepare(`SELECT id, body, created_at AS createdAt, updated_at AS updatedAt
    FROM notes WHERE session_id = ? ORDER BY id`);
  const versions = db.prepare(`SELECT CAST(v.id AS TEXT) AS id, v.note_id AS noteId, v.body, v.saved_at AS savedAt
    FROM note_versions v JOIN notes n ON n.id = v.note_id WHERE n.session_id = ? ORDER BY v.id`);
  const images = db.prepare(`SELECT i.id, i.note_id AS noteId, i.mime, i.width, i.height, i.sha256
    FROM note_images i JOIN notes n ON n.id = i.note_id WHERE n.session_id = ? ORDER BY i.id`);
  // Sort only metadata. Including BLOBs in the sorted query can spool the session's images to a temp file.
  const imageBytes = db.prepare("SELECT bytes FROM note_images WHERE id = ?");
  const draft = db.prepare("SELECT revision, body FROM note_drafts WHERE session_id = ?");
  const checkpoint = db.prepare(`SELECT phase_sequence AS phaseSequence, observed_at AS observedAt,
    source, phase_ms AS phaseMs, total_ms AS totalMs FROM session_checkpoints WHERE session_id = ?`);

  const members: BackupMember[] = [];
  const media = new Map<string, BackupMember>();
  for (const session of sessions) {
    const sessionId = session.id as string;
    const attachments = new Map<string, Attachment>();
    for (const row of images.iterate(sessionId)) {
      const attachment = row as unknown as Attachment;
      const bytes = imageBytes.get(attachment.id)!.bytes as Uint8Array;
      const sha256 = createHash("sha256").update(bytes).digest("hex");
      if (sha256 !== attachment.sha256) throw new InputError("Backup stopped because a saved image failed its SHA-256 check.");
      const path = `media/${sha256}.${attachment.mime === "image/png" ? "png" : "jpg"}`;
      if (!media.has(path)) {
        media.set(path, { path, byteLength: bytes.byteLength, sha256 });
        yield { path, bytes };
      }
      attachments.set(attachment.id, attachment);
    }
    const events = Array.from(readSessionEvents(db, sessionId));
    for (const event of events) {
      if (event.kind === "note.added" && event.payload.imageId !== undefined &&
          attachments.get(event.payload.imageId)?.noteId !== event.payload.noteId) {
        throw new InputError("Backup stopped because a note's saved image is missing.");
      }
    }
    const record = {
      session, notes: notes.all(sessionId), noteVersions: versions.all(sessionId), events,
      attachments: Array.from(attachments.values()), draft: draft.get(sessionId) ?? null,
      checkpoint: checkpoint.get(sessionId) ?? null,
    };
    const bytes = Buffer.from(JSON.stringify(record, null, 2) + "\n", "utf8");
    const path = `sessions/${members.length + 1}.json`;
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    members.push({ path, sessionId, byteLength: bytes.byteLength, sha256 });
    yield { path, bytes };
  }
  if (scope.kind === "session" && !members.length) throw new InputError("The selected session is unavailable for backup.");
  return {
    format: "session-tape-backup", formatVersion: 1, sourceSchemaVersion: schema.user_version as number,
    scope, members: members.concat(Array.from(media.values())),
  };
}
