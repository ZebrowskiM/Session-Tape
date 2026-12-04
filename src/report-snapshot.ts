import type { DatabaseSync } from "node:sqlite";
import type { ReportAmendment, ReportAttachment, SessionEvent, SessionReportSnapshot } from "./contracts";
import { InputError } from "./input-error";
import { readSessionEvents } from "./session-events";

// Store holds a single read transaction over the session header, event log and image metadata.
export function readSessionReport(db: DatabaseSync, sessionId: string): SessionReportSnapshot {
  const session = db.prepare(`
    SELECT id, title, started_at AS startedAt, finished_at AS finishedAt
    FROM sessions WHERE id = ? AND finished_at IS NOT NULL
  `).get(sessionId) as SessionReportSnapshot["session"] | undefined;
  if (!session) throw new InputError("Choose a finished session for the report.");

  const originalEvents: SessionEvent[] = [];
  const amendments: ReportAmendment[] = [];
  let finish: Extract<SessionEvent, { kind: "session.finished" }> | undefined;
  let originalNotes = 0;
  for (const event of readSessionEvents(db, sessionId)) {
    if (!finish) {
      originalEvents.push(event);
      if (event.kind === "note.added") originalNotes++;
      if (event.kind === "session.finished") finish = event;
      continue;
    }
    if (event.kind !== "note.edited" && event.kind !== "note.added") {
      throw new InputError("The report contains an unexpected event after the session finished.");
    }
    // Older edits carry only the note ID, which is also the original note.added event ID.
    const amendment = event.payload.amendment ?? (event.kind === "note.edited"
      ? { kind: "correction", originalEventId: event.payload.noteId } : { kind: "late-note" });
    amendments.push({ ...event, payload: { ...event.payload, amendment } });
  }
  if (!finish) throw new InputError("This session is missing its finish event.");

  const attachments = db.prepare(`
    SELECT i.id, i.note_id AS noteId, i.mime, i.width, i.height, length(i.bytes) AS byteLength, i.sha256
    FROM notes n JOIN note_images i ON i.note_id = n.id
    WHERE n.session_id = ? ORDER BY i.id
  `).all(sessionId) as unknown as ReportAttachment[];
  return {
    session, originalEvents, amendments, attachments,
    counts: { originalEvents: originalEvents.length, originalNotes, amendments: amendments.length, attachments: attachments.length },
    timing: {
      focusMs: finish.payload.focusMs ?? null, pausedMs: finish.payload.pausedMs ?? null,
      breakMs: finish.payload.breakMs ?? null, elapsedMs: finish.elapsedMs, unverified: finish.payload.unverified ?? null,
    },
  };
}
