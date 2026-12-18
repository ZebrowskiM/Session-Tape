import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { ReportAttachment } from "./contracts";
import { InputError } from "./input-error";
import { readSessionEvents } from "./session-events";

export type BackupScope = { kind: "archive" } | { kind: "session"; sessionId: string };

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

// Store holds a single SQLite read transaction across every session and media member.
export function serializeBackup(db: DatabaseSync, scope: BackupScope, stage: StageBackupMember): BackupManifest {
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
        stage(path, bytes);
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
    stage(path, bytes);
  }
  if (scope.kind === "session" && !members.length) throw new InputError("The selected session is unavailable for backup.");
  return {
    format: "session-tape-backup", formatVersion: 1, sourceSchemaVersion: schema.user_version as number,
    scope, members: members.concat(Array.from(media.values())),
  };
}
