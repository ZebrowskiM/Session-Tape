import type { ReportAttachment, SessionEvent } from "./contracts";
import { check, digest, fields, integer, uuid } from "./backup-validation";
import { maxImagePixels } from "./note-image";

type Attachment = Omit<ReportAttachment, "byteLength">;
type Note = { id: string; body: string; createdAt: string; updatedAt: string | null };
type Version = { id: string; noteId: string; body: string; savedAt: string };

export interface BackupRecord {
  session: { id: string; title: string; startedAt: string; finishedAt: string | null };
  notes: Note[];
  noteVersions: Version[];
  events: SessionEvent[];
  attachments: Attachment[];
  draft: { revision: number; body: string } | null;
  checkpoint: {
    phaseSequence: number; observedAt: string; source: "transition" | "heartbeat" | "quit" | "suspend";
    phaseMs: number; totalMs: number;
  } | null;
}

function text(value: unknown, limit = 16000): value is string {
  return typeof value === "string" && value.length <= limit && !/[\0\uD800-\uDFFF]/u.test(value);
}

function timestamp(value: unknown): value is string {
  return typeof value === "string" && value.length <= 27 && Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString() === value;
}

function validateInterruption(value: unknown): void {
  fields(value, ["observation", "observedAgainAt", "unverifiedMs"], ["lastObservedAt", "suspendedAt"]);
  const sleep = value.observation === "resume" || value.observation === "reopen";
  const gap = value.observation === "unclean-restart" || value.observation === "heartbeat-gap";
  check(timestamp(value.observedAgainAt) && (value.unverifiedMs === null || integer(value.unverifiedMs)) &&
    ((sleep && timestamp(value.suspendedAt) && !("lastObservedAt" in value)) ||
      (gap && (value.lastObservedAt === null || timestamp(value.lastObservedAt)) && !("suspendedAt" in value))),
    "Invalid session interruption.");
}

function totals(payload: Record<string, unknown>, breakRequired = false): void {
  check(integer(payload.focusMs) && integer(payload.pausedMs) &&
    (integer(payload.breakMs) || (!breakRequired && payload.breakMs === undefined)), "Invalid phase totals.");
}

const breakEndPhase = new Map([
  ["expired", "focus"], ["early", "focus"], ["finish", "finished"], ["overdue-on-reopen", "paused"],
  ["unobserved-interruption", "paused"], ["interrupted-by-sleep", "paused"], ["missed-during-interruption", "paused"],
]);

function validateEvent(value: unknown, sessionId: string, sequence: number): asserts value is SessionEvent {
  fields(value, ["id", "sessionId", "sequence", "sequenceSource", "occurredAt", "utcOffsetMinutes",
    "elapsedMs", "phase", "kind", "payloadVersion", "payload"]);
  check(value.payloadVersion === 1, "Unsupported event payload version.");
  const { id, sequenceSource, occurredAt, utcOffsetMinutes, elapsedMs, phase, payload } = value;
  check(text(id, 256) && id.length && value.sessionId === sessionId && value.sequence === sequence &&
    (sequenceSource === "recorded" || sequenceSource === "reconstructed"), "Invalid event identity or sequence.");
  check(timestamp(occurredAt) && (utcOffsetMinutes === null || (integer(utcOffsetMinutes, -840) && utcOffsetMinutes <= 840)) &&
    (elapsedMs === null || integer(elapsedMs)) &&
    (phase === null || phase === "focus" || phase === "paused" || phase === "break" || phase === "finished"),
    "Invalid event clock or phase.");

  const times = ["focusMs", "pausedMs", "breakMs"];
  switch (value.kind) {
    case "session.started":
      fields(payload, ["title"]);
      check(text(payload.title, 120) && (phase === "focus" || phase === null), "Invalid session start.");
      break;
    case "session.paused":
    case "session.resumed":
      fields(payload, [], value.kind === "session.paused" ? [...times, "interruption"] : times);
      totals(payload);
      if (payload.interruption !== undefined) validateInterruption(payload.interruption);
      check(phase === (value.kind === "session.paused" ? "paused" : "focus"), "Invalid phase transition.");
      break;
    case "break.started":
      fields(payload, [...times, "durationMs", "deadlineAt"]);
      totals(payload, true);
      check(phase === "break" && integer(payload.durationMs, 1) && timestamp(payload.deadlineAt), "Invalid break start.");
      break;
    case "break.ended":
      fields(payload, [...times, "startSequence", "reason", "effectiveAt", "processedAt"]);
      totals(payload, true);
      check(integer(payload.startSequence, 1) && typeof payload.reason === "string" && breakEndPhase.get(payload.reason) === phase &&
        timestamp(payload.effectiveAt) && timestamp(payload.processedAt), "Invalid break end.");
      break;
    case "session.finished":
      fields(payload, [], [...times, "unverified"]);
      if (Object.keys(payload).length) totals(payload);
      if (payload.unverified !== undefined) {
        fields(payload.unverified, ["knownMs", "unknownIntervals"]);
        check(integer(payload.unverified.knownMs) && integer(payload.unverified.unknownIntervals), "Invalid Finish summary.");
      }
      check(phase === "finished" || phase === null, "Invalid Finish phase.");
      break;
    case "note.added":
    case "note.edited": {
      fields(payload, ["noteId", "body"], ["imageId", "amendment"]);
      const { noteId, body, imageId, amendment } = payload;
      check(uuid(noteId) && text(body) && (imageId === undefined ||
        (uuid(imageId) && value.kind === "note.added" && !amendment)), "Invalid note payload.");
      if (amendment !== undefined) {
        fields(amendment, ["kind"], ["reason", "originalEventId"]);
        check((amendment.reason === undefined || text(amendment.reason, 2000)) &&
          (value.kind === "note.added" ? amendment.kind === "late-note" && !("originalEventId" in amendment)
            : amendment.kind === "correction" && text(amendment.originalEventId, 256)), "Invalid amendment.");
      }
      break;
    }
    default:
      check(false, "Unsupported event kind.");
  }
}

function validateRows(record: Record<string, unknown>): asserts record is Record<string, unknown> & BackupRecord {
  const { session, notes, noteVersions, events, attachments, draft, checkpoint } = record;
  fields(session, ["id", "title", "startedAt", "finishedAt"]);
  check(uuid(session.id) && text(session.title, 120) && session.title.trim() && timestamp(session.startedAt) &&
    (session.finishedAt === null || timestamp(session.finishedAt)), "Invalid session header.");
  check(Array.isArray(notes) && Array.isArray(noteVersions) && Array.isArray(attachments) && Array.isArray(events),
    "Invalid session collections.");

  let previous = "";
  for (const note of notes) {
    fields(note, ["id", "body", "createdAt", "updatedAt"]);
    check(uuid(note.id) && note.id > previous && text(note.body) && timestamp(note.createdAt) &&
      (note.updatedAt === null || timestamp(note.updatedAt)), "Invalid or unordered note.");
    previous = note.id;
  }
  let lastVersion = 0n;
  for (const version of noteVersions) {
    fields(version, ["id", "noteId", "body", "savedAt"]);
    check(typeof version.id === "string" && /^[1-9][0-9]{0,18}$/.test(version.id) &&
      BigInt(version.id) > lastVersion && BigInt(version.id) <= 9223372036854775807n && uuid(version.noteId) &&
      text(version.body) && timestamp(version.savedAt), "Invalid or unordered note version.");
    lastVersion = BigInt(version.id);
  }
  previous = "";
  for (const image of attachments) {
    fields(image, ["id", "noteId", "mime", "width", "height", "sha256"]);
    check(uuid(image.id) && image.id > previous && uuid(image.noteId) && digest(image.sha256) &&
      (image.mime === "image/png" || image.mime === "image/jpeg") &&
      integer(image.width, 1) && integer(image.height, 1) && image.width * image.height <= maxImagePixels,
      "Invalid attachment or image dimensions.");
    previous = image.id;
  }
  if (draft !== null) {
    fields(draft, ["revision", "body"]);
    check(session.finishedAt === null && integer(draft.revision, 1) && text(draft.body), "Invalid saved draft.");
  }
  if (checkpoint !== null) {
    fields(checkpoint, ["phaseSequence", "observedAt", "source", "phaseMs", "totalMs"]);
    check(session.finishedAt === null && integer(checkpoint.phaseSequence, 1) && timestamp(checkpoint.observedAt) &&
      typeof checkpoint.source === "string" && ["transition", "heartbeat", "quit", "suspend"].includes(checkpoint.source) &&
      integer(checkpoint.phaseMs) && integer(checkpoint.totalMs, checkpoint.phaseMs), "Invalid clock checkpoint.");
  }
  for (let i = 0; i < events.length; i++) validateEvent(events[i], session.id, i + 1);
}

// Reconcile each addition and edit with its row history in sequence order. Edit timestamps
// can run backwards, and a revision's savedAt may differ from the event's wall clock.
function validateHistory(record: BackupRecord): void {
  const { session, notes, noteVersions, attachments, events, checkpoint } = record;
  const start = events[0];
  check(start?.kind === "session.started" && start.payload.title === session.title &&
    start.occurredAt === session.startedAt, "Missing or inconsistent session start.");

  const histories = new Map(notes.map(note => [note.id, {
    note, versions: [] as Version[], originalId: "", next: 0, imageId: undefined as string | undefined,
  }]));
  for (const version of noteVersions) {
    const history = histories.get(version.noteId);
    check(history, "Note version refers to a missing note.");
    history.versions.push(version);
  }
  for (const image of attachments) {
    const history = histories.get(image.noteId);
    check(history && !history.imageId, "Invalid attachment owner.");
    history.imageId = image.id;
  }

  let phaseSequence = 1;
  let breakStart: number | null = null;
  let finished = false;
  const lateNotes = new Set<string>();
  const eventIds = new Set([start.id]);
  for (let i = 1; i < events.length; i++) {
    const event = events[i];
    check(!eventIds.has(event.id), "Duplicate event ID.");
    eventIds.add(event.id);
    if (event.kind === "note.added" || event.kind === "note.edited") {
      const { noteId, body, imageId, amendment } = event.payload;
      check(event.phase === null || event.phase === (finished ? "finished" : events[phaseSequence - 1].phase),
        "Note phase disagrees with the session.");
      const history = histories.get(noteId);
      if (finished && event.kind === "note.added") {
        check(!history && !lateNotes.has(noteId) && !imageId && body.trim(), "Invalid late note reference.");
        lateNotes.add(noteId);
        continue;
      }
      check(history && (finished || !amendment), "Invalid note or amendment reference.");
      if (event.kind === "note.added") {
        check(!history.originalId && history.note.createdAt === event.occurredAt && history.imageId === imageId,
          "Invalid note addition or image reference.");
        history.originalId = event.id;
      } else {
        // Older post-Finish edits have no amendment object.
        check(history.originalId && (!amendment || (amendment.kind === "correction" &&
          amendment.originalEventId === history.originalId)), "Invalid correction or edit reference.");
      }
      const expected = history.versions[history.next] ?? history.note;
      check(history.next <= history.versions.length && expected.body === body && (body.trim() || history.imageId),
        "Note history disagrees with the event log.");
      history.next++;
      continue;
    }
    check(!finished && event.kind !== "session.started", "Unexpected session event.");
    if (event.kind === "break.ended") {
      check(breakStart === event.payload.startSequence, "Invalid break reference.");
      if (event.payload.reason === "finish") {
        check(events[i + 1]?.kind === "session.finished", "Missing Finish after break end.");
      }
      breakStart = null;
    } else {
      check(breakStart === null, "Missing break end.");
      if (event.kind === "break.started") breakStart = event.sequence;
    }
    if (event.kind === "session.finished") {
      check(event.occurredAt === session.finishedAt, "Inconsistent Finish timestamp.");
      finished = true;
    } else {
      phaseSequence = event.sequence;
    }
  }
  check(finished === (session.finishedAt !== null), "Missing or unexpected Finish event.");
  check(!checkpoint || checkpoint.phaseSequence === phaseSequence, "Checkpoint refers to the wrong phase.");
  for (const { note, versions, next } of histories.values()) {
    check(next === versions.length + 1 && (note.updatedAt !== null) === (versions.length > 0) &&
      (!versions.length || versions[0].savedAt === note.createdAt), "Incomplete note history.");
  }
}

export function readBackupRecord(value: unknown, sessionId: string): BackupRecord {
  fields(value, ["session", "notes", "noteVersions", "events", "attachments", "draft", "checkpoint"]);
  validateRows(value);
  check(value.session.id === sessionId, "Session ID does not match the manifest.");
  validateHistory(value);
  return value;
}
