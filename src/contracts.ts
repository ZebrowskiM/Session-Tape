export type SessionPhase = "focus" | "paused" | "break";
export interface PhaseTotals {
  focusMs: number;
  pausedMs: number;
  breakMs: number;
}

export interface UnverifiedTime {
  knownMs: number;
  unknownIntervals: number;
}

export interface UnobservedInterruption {
  lastObservedAt: string | null;
  observedAgainAt: string;
  observation: "unclean-restart" | "heartbeat-gap";
  unverifiedMs: number | null;
}

export interface SleepInterruption {
  suspendedAt: string;
  observedAgainAt: string;
  observation: "resume" | "reopen";
  unverifiedMs: number | null;
}

export interface SessionClock extends PhaseTotals {
  unverified?: UnverifiedTime;
  frozen?: boolean;
  totalMs: number;
  partial: boolean;
}

export interface PhaseTarget {
  sessionId: string;
  expectedSequence: number;
}

export interface PhaseChange extends PhaseTarget {
  phase: "focus" | "paused";
}

export interface BreakRequest extends PhaseTarget {
  minutes: number;
}

export interface Session extends PhaseTotals {
  // Totals cover measured intervals through the last phase change.
  phase: SessionPhase | null;
  phaseSequence: number;
  breakDeadlineAt: string | null;
  breakDurationMs: number | null;
  id: string;
  title: string;
  startedAt: string;
}

export interface Note {
  id: string;
  imageId: string | null;
  sessionId: string;
  sessionTitle: string;
  body: string;
  createdAt: string;
  updatedAt: string;
  versions: NoteVersion[];
}

export interface NoteVersion {
  body: string;
  savedAt: string;
  matchesSearch?: boolean;
}

export type AmendmentLink =
  | { kind: "correction"; originalEventId: string; reason?: string }
  | { kind: "late-note"; reason?: string };

export interface AmendmentResult {
  id: string;
  sessionId: string;
  sessionTitle: string;
  sequence: number;
  kind: AmendmentLink["kind"];
  occurredAt: string;
  utcOffsetMinutes: number | null;
  body: string;
  reason: string | null;
  originalBody: string | null;
}

export interface Snapshot {
  active: Session | null;
  draft: NoteDraft | null;
  clock: SessionClock | null;
  breakRemainingMs: number | null;
  notes: Note[];
  amendments?: AmendmentResult[];
  archivePage?: {
    page: number; pages: number; total: number;
    sessions: { id: string; title: string; startedAt: string }[];
  };
}

export interface ArchiveQuery {
  search: string;
  view?: "notes" | "amendments";
  amendmentDate?: string;
  sessionId?: string | null;
  page: number;
  pageSize: number;
}

// Events written before timed breaks have no break total.
type HistoricalTotals = Omit<PhaseTotals, "breakMs"> & { breakMs?: number };
export type BreakEndReason = "expired" | "early" | "finish" | "overdue-on-reopen" | "unobserved-interruption" | "interrupted-by-sleep" | "missed-during-interruption";

export type SessionEventData =
  | { kind: "session.started"; payload: { title: string } }
  | { kind: "session.paused"; payload: HistoricalTotals & { interruption?: SleepInterruption | UnobservedInterruption } }
  | { kind: "session.resumed"; payload: HistoricalTotals }
  | { kind: "break.started"; payload: PhaseTotals & { durationMs: number; deadlineAt: string } }
  | { kind: "break.ended"; payload: PhaseTotals & {
      startSequence: number; reason: BreakEndReason; effectiveAt: string; processedAt: string;
    } }
  | { kind: "session.finished"; payload: (HistoricalTotals & { unverified?: UnverifiedTime }) | Record<string, never> }
  | { kind: "note.added" | "note.edited"; payload: { noteId: string; body: string; imageId?: string; amendment?: AmendmentLink } };

export type SessionEvent = SessionEventData & {
  id: string;
  sessionId: string;
  sequence: number;
  sequenceSource: "recorded" | "reconstructed";
  occurredAt: string;
  utcOffsetMinutes: number | null;
  // Process monotonic time since session start. Inclusion of system sleep depends on the OS.
  elapsedMs: number | null;
  phase: SessionPhase | "finished" | null;
  payloadVersion: 1;
};

export interface SessionEventQuery {
  sessionId: string;
  afterSequence?: number;
}

export interface SessionEventPage {
  events: SessionEvent[];
  // Pass this as afterSequence for the next page. Null means this read reached the end.
  nextSequence: number | null;
}

export interface NoteInput {
  id: string;
  sessionId: string;
  body: string;
  imageId?: string;
  draftRevision?: number;
}

export type FinishDraft = {
  sessionId: string;
  expectedRevision: number;
} & ({ action: "empty" | "discard" } | { action: "save"; imageId?: string });

export interface NoteDraft {
  sessionId: string;
  revision: number;
  body: string;
}

export interface DraftInput {
  sessionId: string;
  expectedRevision: number;
  body: string;
}

export interface LateNoteInput {
  id: string;
  sessionId: string;
  body: string;
  reason?: string;
}

export interface NoteEditInput {
  sessionId?: string;
  reason?: string;
  id: string;
  body: string;
  expectedUpdatedAt: string;
}

export type Reply<T> = { ok: true; value: T } | { ok: false; error: string };
export type View = "archive" | "panel";

export interface SessionTape {
  prepareImage(sessionId: string, bytes: Uint8Array): Promise<Reply<{ id: string; preview: string }>>;
  discardImage(id: string): Promise<Reply<void>>;
  snapshot(query: string | ArchiveQuery): Promise<Reply<Snapshot>>;
  note(id: string): Promise<Reply<Note>>;
  sessionEvents(query: SessionEventQuery): Promise<Reply<SessionEventPage>>;
  start(title: string): Promise<Reply<void>>;
  changePhase(input: PhaseChange): Promise<Reply<void>>;
  startBreak(input: BreakRequest): Promise<Reply<void>>;
  inspectFinishDraft(sessionId: string): Promise<Reply<NoteDraft>>;
  finish(input: string | FinishDraft): Promise<Reply<void>>;
  addNote(note: NoteInput): Promise<Reply<void>>;
  readDraft(sessionId: string): Promise<Reply<NoteDraft>>;
  saveDraft(input: DraftInput): Promise<Reply<NoteDraft>>;
  addLateNote(note: LateNoteInput): Promise<Reply<void>>;
  editNote(note: NoteEditInput): Promise<Reply<void>>;
  show(view: View | "mini"): Promise<Reply<void>>;
  hidePanel(): Promise<Reply<void>>;
  isMini(): Promise<Reply<boolean>>;
  onMiniChange(listener: (mini: boolean) => void): () => void;
  onPrepareDraft(prepare: (reason: "close" | "finish") => Promise<boolean>, release: () => void): void;
  onDraftChange(listener: (draft: NoteDraft) => void): () => void;
  onChange(listener: (phaseOnly: boolean) => void): () => void;
}
