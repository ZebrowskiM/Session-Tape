import { indexArchiveEvent, rebuildArchiveIndex, searchArchive, searchFold } from "./archive-search";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import type { AmendmentLink, AmendmentResult, ArchiveQuery, ArchiveSearchQuery, BreakEndReason, BreakRequest, DraftInput, Note, NoteDraft, NoteVersion, PhaseChange, PhaseTarget, PhaseTotals, Session, SessionEvent, SessionEventData, SessionEventPage, Snapshot, SleepInterruption, UnobservedInterruption, UnverifiedTime } from "./contracts";
import { saveMigrationSnapshot } from "./migration-snapshot";
import { migrateSessionEvents, phaseEventKinds, readSessionEvents } from "./session-events";
import { readSessionReport } from "./report-snapshot";
import { backupMembers, readBackupPreview, serializeBackup, type BackupScope, type StageBackupMember } from "./backup-snapshot";
import type { PreparedImage } from "./note-image";
import { InputError } from "./input-error";
export { InputError } from "./input-error";

const CURRENT_SCHEMA_VERSION = 11;
const EVENT_PAGE_SIZE = 100;
export const HEARTBEAT_MS = 15_000;
const GAP_MS = 2 * HEARTBEAT_MS;

type CheckpointSource = "transition" | "heartbeat" | "quit" | "suspend";
type PageOptions = Omit<ArchiveQuery, "search">;
type Observation = { at: Date; now: number };

interface Checkpoint {
  observed_at: string;
  phase_ms: number;
  total_ms: number;
  source: CheckpointSource;
}

interface BreakTimer {
  deadline: number; // Monotonic time in this process.
  overdueOnOpen: boolean;
}

interface PhaseAnchor {
  sessionId: string;
  sequence: number;
  at: number;
  carriedMs?: number; // Observed in this phase before this process opened the archive.
  timer?: BreakTimer;
}

function textField(raw: unknown, name: string, maxLength: number, allowEmpty = false): string {
  if (typeof raw !== "string" || raw.length > maxLength || (!allowEmpty && !raw.trim())) {
    throw new InputError(`Enter a valid ${name} (up to ${maxLength} characters).`);
  }
  return raw.trim();
}

function optionalReason(raw: unknown): string | undefined {
  return raw === undefined ? undefined : textField(raw, "reason", 2000, true) || undefined;
}

function caseFold(value: string): string {
  return Array.from(value, character => character.toLowerCase()).join("").replace(/\u03c2/g, "\u03c3");
}

function uuid(raw: unknown): string {
  if (typeof raw !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(raw)) {
    throw new InputError("This entry has an invalid ID. Reopen the window and try again.");
  }
  return raw;
}

function backupScope(raw: unknown): BackupScope {
  if (raw && typeof raw === "object" && "kind" in raw) {
    if (raw.kind === "session" && "sessionId" in raw) return { kind: "session", sessionId: uuid(raw.sessionId) };
    if (raw.kind === "archive" && !("sessionId" in raw)) return { kind: "archive" };
  }
  throw new InputError("Choose an archive or a session to back up.");
}

function draftRevision(raw: unknown): number {
  if (typeof raw !== "number" || !Number.isSafeInteger(raw) || raw < 0 || raw >= Number.MAX_SAFE_INTEGER) {
    throw new InputError("Invalid draft revision.");
  }
  return raw;
}

function checkTarget(active: Session | null, id: string, sequence: number): asserts active is Session {
  if (active?.id !== id) throw new InputError("That session is already closed or unavailable.");
  if (active.phaseSequence !== sequence) throw new InputError("The session phase changed. Try again.");
}

function phaseTarget(raw: unknown): PhaseTarget {
  if (!raw || typeof raw !== "object") throw new InputError("Select a session phase.");
  const { sessionId, expectedSequence } = raw as Partial<PhaseTarget>;
  if (typeof expectedSequence !== "number" || !Number.isSafeInteger(expectedSequence) || expectedSequence < 1) {
    throw new InputError("Invalid phase change.");
  }
  return { sessionId: uuid(sessionId), expectedSequence };
}

export class Store {
  private readonly db: DatabaseSync;
  readonly upgradeCopyPath: string | null;
  // After reopening, we can extend a measured minimum but cannot date events on the original clock.
  private clockOrigin: { sessionId: string; monotonicMs: number; recoveredMinimumMs?: number } | null = null;

  private phaseAnchor: PhaseAnchor | null = null;

  // Freeze at the first power notification, even if SQLite needs a retry.
  private sleep: { sessionId: string; sequence: number; suspended: Observation; woke?: Observation } | null = null;

  private lastSample?: Observation;

  // Only the single-instance desktop process can interpret an open archive as a process restart.
  constructor(path: string, private readonly monotonicNow: () => number = () => performance.now(),
              private readonly clockOwner?: { onPhaseChange(): void }) {
    this.db = new DatabaseSync(path);
    try {
      this.db.function("search_fold", { deterministic: true }, value => searchFold(String(value)));
      this.db.function("unicode_lower", { deterministic: true }, value =>
        typeof value === "string" ? caseFold(value) : value);
      this.db.exec("PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;");
      this.upgradeCopyPath = this.upgrade();
      this.transaction(this.clockOwner ? "write" : "read", () => this.restoreClock());
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  private sample(): Observation {
    return { now: Math.floor(this.monotonicNow()), at: new Date() };
  }

  private restoreClock(): void {
    const active = this.active();
    if (!active) return;
    const end = this.sample();
    const saved = this.readCheckpoint(active);
    if (saved?.source === "suspend") {
      this.recoverSleep(active.id, end, "reopen");
      return;
    }
    const minimum = this.recoveredTotal(active, saved?.total_ms);
    const sinceSaved = saved ? end.at.getTime() - Date.parse(saved.observed_at) : NaN;
    // An immediate relaunch of the same recovery must not append another pause. A later outage is a new gap.
    const alreadyRecovered = saved?.phase_ms === 0 && active.phase === "paused" && sinceSaved >= 0 && sinceSaved < GAP_MS
      && this.db.prepare(`SELECT 1 FROM session_events WHERE session_id = ? AND sequence = ?
        AND json_type(payload, '$.interruption') = 'object'`).get(active.id, active.phaseSequence);
    if (this.clockOwner && saved?.source !== "quit" && !alreadyRecovered) {
      // Older releases could commit a timed note after the last checkpoint. Its time is already in minimum.
      const latest = this.db.prepare(`SELECT occurred_at FROM session_events WHERE session_id = ?
        AND sequence >= ? AND sequence_source = 'recorded' AND (? IS NULL OR elapsed_ms > ?)
        ORDER BY sequence DESC LIMIT 1`).get(active.id, active.phaseSequence, saved?.total_ms ?? null, saved?.total_ms ?? null);
      const lastAt = latest ? String(latest.occurred_at) : saved?.observed_at ?? null;
      const wallMs = lastAt === null ? NaN : end.at.getTime() - Date.parse(lastAt);
      const rolledBack = latest && saved && Date.parse(String(latest.occurred_at)) < Date.parse(saved.observed_at);
      this.recordInterruption(active, saved?.phase_ms ?? 0, minimum, end, {
        observation: "unclean-restart", lastObservedAt: lastAt, observedAgainAt: end.at.toISOString(),
        unverifiedMs: wallMs >= 0 && !rolledBack ? wallMs : null,
      });
      return;
    }
    this.clockOrigin = { sessionId: active.id, monotonicMs: end.now, recoveredMinimumMs: minimum };
    this.phaseAnchor = { sessionId: active.id, sequence: active.phaseSequence, at: end.now, carriedMs: saved?.phase_ms ?? 0 };
    this.lastSample = end;
    if (active.phase === "break") {
      this.phaseAnchor.timer = this.breakTimer(active, end.now, end.at);
      if (this.settleBreak(active, end.now, end.at)) {
        this.observePhase(this.active(), end.now, end.at, "transition");
        return;
      }
    }
    if (this.clockOwner && saved?.source === "quit") this.observePhase(active, end.now, end.at, "heartbeat");
  }

  private upgrade(): string | null {
    const schemaVersion = this.db.prepare("PRAGMA user_version");
    if (schemaVersion.get()?.user_version === CURRENT_SCHEMA_VERSION) {
      if (!this.db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'archive_fts'").get()) this.rebuildSearch();
      return null;
    }
    let snapshotPath: string | undefined;
    try {
      this.db.exec("BEGIN IMMEDIATE");
      // Another connection may have completed the upgrade before we acquired the write lock.
      let version = schemaVersion.get()?.user_version;
      if (typeof version === "number" && version > 0 && version < CURRENT_SCHEMA_VERSION) {
        const sourcePath = this.db.location();
        if (sourcePath) snapshotPath = saveMigrationSnapshot(sourcePath, version);
      }
      if (version === 0) {
        this.db.exec(`
          CREATE TABLE sessions (
            id TEXT PRIMARY KEY NOT NULL,
            title TEXT NOT NULL,
            started_at TEXT NOT NULL,
            finished_at TEXT
          );
          CREATE UNIQUE INDEX only_one_active ON sessions ((1)) WHERE finished_at IS NULL;
          CREATE TABLE notes (
            id TEXT PRIMARY KEY NOT NULL,
            session_id TEXT NOT NULL REFERENCES sessions(id),
            body TEXT NOT NULL,
            created_at TEXT NOT NULL
          );
          CREATE INDEX notes_by_session ON notes(session_id);
          PRAGMA user_version = 1;
        `);
        version = 1;
      }
      if (version === 1) {
        this.db.exec(`
          ALTER TABLE notes ADD COLUMN updated_at TEXT;
          CREATE TABLE note_versions (
            id INTEGER PRIMARY KEY,
            note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
            body TEXT NOT NULL,
            saved_at TEXT NOT NULL
          );
          CREATE INDEX note_versions_by_note ON note_versions(note_id);
          PRAGMA user_version = 2;
        `);
        version = 2;
      }
      if (version === 2 || version === 3 || version === 4 || version === 5) {
        migrateSessionEvents(this.db, version);
        version = 6;
      }
      if (version === 6) {
        this.db.exec(`CREATE TABLE note_images (
          id TEXT PRIMARY KEY, note_id TEXT NOT NULL UNIQUE REFERENCES notes(id) ON DELETE CASCADE,
          mime TEXT NOT NULL CHECK(mime IN ('image/png','image/jpeg')),
          width INTEGER NOT NULL CHECK(width > 0), height INTEGER NOT NULL CHECK(height > 0),
          sha256 TEXT NOT NULL, bytes BLOB NOT NULL, thumbnail BLOB NOT NULL
        ) STRICT;`);
        this.db.exec("PRAGMA user_version = 7");
        version = 7;
      }
      if (version === 7 || version === 8) {
        if (version === 8) this.db.exec("ALTER TABLE session_checkpoints RENAME TO checkpoints_v8");
        this.db.exec(`CREATE TABLE session_checkpoints (
          session_id TEXT PRIMARY KEY, phase_sequence INTEGER NOT NULL,
          observed_at TEXT NOT NULL, source TEXT NOT NULL CHECK(source IN ('transition','heartbeat','quit','suspend')),
          phase_ms INTEGER NOT NULL CHECK(phase_ms >= 0), total_ms INTEGER NOT NULL CHECK(total_ms >= phase_ms),
          FOREIGN KEY (session_id, phase_sequence) REFERENCES session_events(session_id, sequence) ON DELETE CASCADE
        ) STRICT;`);
        if (version === 8) {
          this.db.exec(`INSERT INTO session_checkpoints(session_id, phase_sequence, observed_at, source, phase_ms, total_ms)
            SELECT session_id, phase_sequence, observed_at, source, phase_ms, total_ms FROM checkpoints_v8;
            DROP TABLE checkpoints_v8;`);
        }
        this.db.exec(`CREATE INDEX session_sleep_gaps ON session_events(session_id)
          WHERE kind = 'session.paused' AND json_type(payload, '$.interruption') = 'object'`);
        this.db.exec("PRAGMA user_version = 9");
        version = 9;
      }
      if (version === 9) {
        this.db.exec(`CREATE TABLE note_drafts (
          session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
          revision INTEGER NOT NULL CHECK(revision > 0),
          body TEXT NOT NULL
        ) STRICT;`);
        this.db.exec("PRAGMA user_version = 10");
        version = 10;
      }
      if (version === 10) {
        rebuildArchiveIndex(this.db);
        this.db.exec("PRAGMA user_version = 11");
      } else if (version !== CURRENT_SCHEMA_VERSION) {
        throw new Error("This database was created by a different version of Session Tape.");
      }
      if (this.db.prepare("PRAGMA foreign_key_check").get()) {
        throw new Error("The upgraded archive contains a broken record reference.");
      }
      this.db.exec("COMMIT");
      return snapshotPath ?? null;
    } catch (error) {
      if (snapshotPath) {
        const reason = error instanceof Error ? error.message : String(error);
        throw new Error(`Upgrade failed. The verified pre-upgrade copy is at\n${snapshotPath}\n\n${reason}`, { cause: error });
      }
      throw error;
    }
  }

  private transaction<T>(mode: "read" | "write", action: () => T): T {
    const originalAnchor = this.phaseAnchor;
    const originalClock = this.clockOrigin;
    const originalSample = this.lastSample;
    this.db.exec(mode === "write" ? "BEGIN IMMEDIATE" : "BEGIN");
    try {
      const result = action();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.phaseAnchor = originalAnchor;
      this.clockOrigin = originalClock;
      this.lastSample = originalSample;
      if (this.db.isTransaction) this.db.exec("ROLLBACK");
      throw error;
    }
  }

  private appendEvent(id: string, sessionId: string, at: Date, event: SessionEventData,
                      phase: SessionEvent["phase"], elapsedMs: number | null): number {
    const row = this.db.prepare(`
      INSERT INTO session_events
        (id, session_id, sequence, occurred_at, utc_offset_minutes, elapsed_ms, phase, kind, payload)
      SELECT ?, ?, COALESCE(MAX(sequence), 0) + 1, ?, ?, ?, ?, ?, ?
      FROM session_events WHERE session_id = ? RETURNING sequence
    `).get(id, sessionId, at.toISOString(), -at.getTimezoneOffset(), elapsedMs, phase,
      event.kind, JSON.stringify(event.payload), sessionId);
    if (event.kind === "session.started" || event.kind === "note.added" || event.kind === "note.edited") {
      indexArchiveEvent(this.db, id);
    }
    return row!.sequence as number;
  }

  private elapsed(sessionId: string, now = this.monotonicNow()): number | null {
    if (this.clockOrigin?.sessionId !== sessionId || this.clockOrigin.recoveredMinimumMs !== undefined) return null;
    return Math.floor(now) - this.clockOrigin.monotonicMs;
  }

  private recoveredTotal(active: Session, savedTotal?: number): number {
    // A note can prove the original clock ran past its last phase checkpoint.
    // Carry only that difference forward alongside all checkpointed phase time.
    const row = this.db.prepare(`SELECT
      (SELECT elapsed_ms FROM session_events WHERE session_id = ? AND elapsed_ms IS NOT NULL
        ORDER BY sequence DESC LIMIT 1) AS lastEvent,
      (SELECT elapsed_ms FROM session_events WHERE session_id = ? AND elapsed_ms IS NOT NULL
        AND kind IN (${phaseEventKinds}) ORDER BY sequence DESC LIMIT 1) AS lastPhase`).get(active.id, active.id)!;
    // A timed note after the heartbeat can raise the total without identifying its phase time.
    if (savedTotal !== undefined) return Math.max(savedTotal, Number(row.lastEvent ?? 0));
    const beyondCheckpoint = Math.max(0, Number(row.lastEvent ?? 0) - Number(row.lastPhase ?? 0));
    return active.focusMs + active.breakMs + active.pausedMs + beyondCheckpoint;
  }

  sessionEvents(raw: unknown): SessionEventPage {
    if (!raw || typeof raw !== "object") throw new InputError("Select a session.");
    const query = raw as Record<string, unknown>;
    const sessionId = uuid(query.sessionId);
    const after = query.afterSequence === undefined ? 0 : query.afterSequence;
    if (typeof after !== "number" || !Number.isSafeInteger(after) || after < 0) {
      throw new InputError("Invalid event sequence.");
    }
    const events = Array.from(readSessionEvents(this.db, sessionId, after, EVENT_PAGE_SIZE + 1));
    if (events.length <= EVENT_PAGE_SIZE) return { events, nextSequence: null };
    events.pop();
    return { events, nextSequence: events[events.length - 1].sequence };
  }

  reportSnapshot(rawId: unknown) {
    const sessionId = uuid(rawId);
    return this.transaction("read", () => readSessionReport(this.db, sessionId));
  }

  previewBackup(raw: unknown) {
    const scope = backupScope(raw);
    return readBackupPreview(this.db, scope);
  }

  backupSnapshot(scope: BackupScope, stage: StageBackupMember) {
    const selected = backupScope(scope);
    return this.transaction("read", () => serializeBackup(this.db, selected, stage));
  }

  // The asynchronous ZIP writer must never hold a transaction on the live editor connection.
  async streamBackup(scope: BackupScope, expectedRevision: string,
                     stage: (path: string, bytes: Uint8Array) => Promise<void>) {
    const selected = backupScope(scope);
    const path = this.db.location();
    if (!path) throw new InputError("Backups require an archive on disk.");
    const reader = new DatabaseSync(path, { readOnly: true });
    try {
      reader.exec("BEGIN");
      if (readBackupPreview(reader, selected).revision !== expectedRevision) return null;
      using members = backupMembers(reader, selected);
      let item = members.next();
      while (!item.done) {
        await stage(item.value.path, item.value.bytes);
        item = members.next();
      }
      return item.value;
    } finally {
      reader.close();
    }
  }

  private active(): Session | null {
    const row = this.db.prepare(`
      SELECT s.id, s.title, s.started_at AS startedAt, e.phase, e.sequence AS phaseSequence,
        coalesce(json_extract(e.payload, '$.focusMs'), 0) AS focusMs,
        coalesce(json_extract(e.payload, '$.pausedMs'), 0) AS pausedMs,
        coalesce(json_extract(e.payload, '$.breakMs'), 0) AS breakMs,
        json_extract(e.payload, '$.deadlineAt') AS breakDeadlineAt,
        json_extract(e.payload, '$.durationMs') AS breakDurationMs
      FROM sessions s JOIN session_events e ON e.session_id = s.id
      WHERE s.finished_at IS NULL AND e.kind IN (${phaseEventKinds})
      ORDER BY e.sequence DESC LIMIT 1
    `).get();
    return row ? row as unknown as Session : null;
  }

  private measuredPhaseMs(active: Session, now: number): number {
    const anchor = this.phaseAnchor;
    if (!active.phase || anchor?.sessionId !== active.id || anchor.sequence !== active.phaseSequence) return 0;
    return (anchor.carriedMs ?? 0) + now - anchor.at;
  }

  private phaseTotals(active: Session, now: number, committing = false): PhaseTotals {
    let duration = this.measuredPhaseMs(active, now);
    if (committing) {
      // Another connection may have checkpointed this phase since we last observed it.
      const saved = this.db.prepare(`SELECT phase_ms FROM session_checkpoints WHERE session_id = ?
        AND phase_sequence = ?`).get(active.id, active.phaseSequence);
      duration = Math.max(duration, Number(saved?.phase_ms ?? 0));
    }
    return {
      focusMs: active.focusMs + (active.phase === "focus" ? duration : 0),
      pausedMs: active.pausedMs + (active.phase === "paused" ? duration : 0),
      breakMs: active.breakMs + (active.phase === "break" ? duration : 0),
    };
  }

  private breakTimer(active: Session, now: number, at: Date): BreakTimer {
    const anchor = this.phaseAnchor;
    if (anchor?.sessionId === active.id && anchor.sequence === active.phaseSequence && anchor.timer) {
      return anchor.timer;
    }
    // Across processes only the persisted UTC deadline survives. Count from this observation.
    const carried = anchor?.sessionId === active.id && anchor.sequence === active.phaseSequence ? anchor.carriedMs ?? 0 : 0;
    const remaining = Math.min(active.breakDurationMs! - carried, Date.parse(active.breakDeadlineAt!) - at.getTime());
    return { deadline: now + Math.max(0, remaining), overdueOnOpen: remaining <= 0 };
  }

  private breakDeadline(active: Session | null, now: number): number | null {
    return active?.phase === "break" ? this.breakTimer(active, now, new Date()).deadline : null;
  }

  breakRemainingMs(active = this.active()): number | null {
    if (this.sleep) return null;
    const now = Math.floor(this.monotonicNow());
    const deadline = this.breakDeadline(active, now);
    return deadline === null ? null : Math.max(0, deadline - now);
  }

  private endBreak(active: Session, reason: BreakEndReason, boundary: number, processed: Date): PhaseTotals {
    const expired = reason === "expired" || reason === "overdue-on-reopen";
    const effectiveAt = expired ? active.breakDeadlineAt! : processed.toISOString();
    const phase = reason === "finish" ? "finished" : reason === "overdue-on-reopen" ? "paused" : "focus";
    const totals = this.phaseTotals(active, boundary, true);
    const sequence = this.appendEvent(`${active.id}:break-end:${active.phaseSequence}`, active.id, processed, {
      kind: "break.ended",
      payload: { ...totals, startSequence: active.phaseSequence, reason, effectiveAt, processedAt: processed.toISOString() },
    }, phase, this.elapsed(active.id, boundary));
    this.phaseAnchor = { sessionId: active.id, sequence, at: boundary };
    return totals;
  }

  private settleBreak(active: Session | null, now: number, at: Date): boolean {
    if (active?.phase !== "break") return false;
    const timer = this.breakTimer(active, now, at);
    if (now < timer.deadline) return false;
    this.endBreak(active, timer.overdueOnOpen ? "overdue-on-reopen" : "expired", timer.deadline, at);
    return true;
  }

  expireBreak(): boolean {
    if (this.sleep) return false;
    return this.writeTimed((_active, _now, _at, expired) => expired);
  }

  // A save, phase command or Finish can reach the write lock before the scheduled callback.
  private writeTimed<T>(action: (active: Session | null, now: number, at: Date, expired: boolean) => T): T {
    this.checkContinuity();
    return this.transaction("write", () => {
      const active = this.active();
      if (this.sleep || (active && this.readCheckpoint(active)?.source === "suspend")) {
        throw new InputError("Session timing will be available after wake recovery.");
      }
      const now = Math.floor(this.monotonicNow());
      const at = new Date();
      const previous = this.phaseAnchor;
      const expired = this.settleBreak(active, now, at);
      const result = action(expired ? this.active() : active, now, at, expired);
      if (previous !== this.phaseAnchor) this.observePhase(this.active(), now, at, "transition");
      else if (this.clockOwner) this.observePhase(this.active(), now, at, "heartbeat");
      return result;
    });
  }

  private saveCheckpoint(id: string, sequence: number, sample: Observation, source: CheckpointSource,
                         phaseMs: number, totalMs: number): void {
    const result = this.db.prepare(`INSERT INTO session_checkpoints(session_id, phase_sequence, observed_at, source, phase_ms, total_ms)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(session_id) DO UPDATE SET phase_sequence=excluded.phase_sequence, observed_at=excluded.observed_at,
        source=excluded.source, phase_ms=CASE WHEN excluded.phase_sequence = phase_sequence
          THEN max(phase_ms, excluded.phase_ms) ELSE excluded.phase_ms END, total_ms=max(total_ms, excluded.total_ms)
      WHERE excluded.phase_sequence > phase_sequence OR (excluded.phase_sequence = phase_sequence
        AND session_checkpoints.source != 'suspend' AND (excluded.source = 'suspend'
          OR (excluded.phase_ms >= phase_ms AND excluded.total_ms >= total_ms)))`)
      .run(id, sequence, sample.at.toISOString(), source, phaseMs, totalMs);
    if (result.changes) this.lastSample = sample;
  }

  private observePhase(active: Session | null, now: number, at: Date, source: CheckpointSource): void {
    const anchor = this.phaseAnchor;
    if (!active || anchor?.sessionId !== active.id || anchor.sequence !== active.phaseSequence) return;
    const boundary = Math.min(now, anchor.timer?.deadline ?? now);
    const phaseMs = this.measuredPhaseMs(active, boundary);
    const origin = this.clockOrigin;
    const measured = active.focusMs + active.breakMs + active.pausedMs + phaseMs;
    const totalMs = origin?.sessionId === active.id
      ? Math.max(measured, (origin.recoveredMinimumMs ?? 0) + now - origin.monotonicMs) : measured;
    this.saveCheckpoint(active.id, active.phaseSequence, { now, at }, source, phaseMs, totalMs);
  }

  checkpoint(source: "heartbeat" | "quit"): void {
    if (!this.phaseAnchor || this.sleep) return;
    if (this.checkContinuity() && source === "heartbeat") return;
    const expired = this.transaction("write", () => {
      const { now, at } = this.sample();
      const active = this.active();
      const settled = !!this.clockOwner && this.settleBreak(active, now, at);
      this.observePhase(settled ? this.active() : active, now, at, source);
      return settled;
    });
    if (expired) this.clockOwner?.onPhaseChange();
  }

  private readCheckpoint(active: Session): Checkpoint | undefined {
    return this.db.prepare(`SELECT observed_at, phase_ms, total_ms, source FROM session_checkpoints
      WHERE session_id = ? AND phase_sequence = ?`).get(active.id, active.phaseSequence) as unknown as Checkpoint | undefined;
  }

  private checkContinuity(): boolean {
    const last = this.lastSample;
    if (!this.clockOwner || !last || !this.phaseAnchor || this.sleep) return false;
    const end = this.sample();
    const wallMs = end.at.getTime() - last.at.getTime();
    const monotonicMs = end.now - last.now;
    if (Math.max(Math.abs(wallMs), monotonicMs) < GAP_MS) return false;
    const changed = this.transaction("write", () => {
      const active = this.active();
      const anchor = this.phaseAnchor;
      if (!active || active.id !== anchor?.sessionId || active.phaseSequence !== anchor.sequence) return false;
      const saved = this.readCheckpoint(active);
      if (!saved || saved.source === "suspend") return false;
      const duration = wallMs >= 0 && Math.abs(wallMs - monotonicMs) < HEARTBEAT_MS ? wallMs : null;
      this.recordInterruption(active, saved.phase_ms, saved.total_ms, end, {
        observation: "heartbeat-gap", lastObservedAt: last.at.toISOString(),
        observedAgainAt: end.at.toISOString(), unverifiedMs: duration,
      });
      return true;
    });
    if (changed) this.clockOwner.onPhaseChange();
    return changed;
  }

  private saveSuspend(sessionId: string, sequence: number, { now, at }: Observation): void {
    let active = this.active();
    if (active?.id !== sessionId || active.phaseSequence !== sequence || this.readCheckpoint(active)?.source === "suspend") return;
    if (this.settleBreak(active, now, at)) active = this.active();
    this.observePhase(active, now, at, "suspend");
  }

  suspend(): void {
    if (this.sleep) {
      // Storage may still be unavailable after a wake. Keep the whole unsettled interval unverified.
      delete this.sleep.woke;
      return;
    }
    if (!this.phaseAnchor) return;
    this.checkContinuity();
    const suspended = { now: Math.floor(this.monotonicNow()), at: new Date() };
    const { sessionId, sequence } = this.phaseAnchor;
    this.sleep = { sessionId, sequence, suspended };
    this.transaction("write", () => this.saveSuspend(sessionId, sequence, suspended));
  }

  wake(): boolean {
    const sleep = this.sleep;
    if (!sleep) return this.checkContinuity();
    const woke = sleep.woke ??= { now: Math.floor(this.monotonicNow()), at: new Date() };
    const recovered = this.transaction("write", () => {
      this.saveSuspend(sleep.sessionId, sleep.sequence, sleep.suspended);
      return this.recoverSleep(sleep.sessionId, woke, "resume", sleep.suspended.at);
    });
    this.sleep = null;
    return recovered;
  }

  private recoverSleep(id: string, { now, at }: Observation, observation: "resume" | "reopen", expectedStart?: Date): boolean {
    const active = this.active();
    if (active?.id !== id) return false;
    const saved = this.readCheckpoint(active);
    if (saved?.source !== "suspend" || (expectedStart && saved.observed_at !== expectedStart.toISOString())) return false;
    const duration = at.getTime() - Date.parse(saved.observed_at);
    this.recordInterruption(active, saved.phase_ms, this.recoveredTotal(active, saved.total_ms), { now, at }, {
      suspendedAt: saved.observed_at, observedAgainAt: at.toISOString(), observation, unverifiedMs: duration >= 0 ? duration : null,
    });
    return true;
  }

  private recordInterruption(active: Session, carriedMs: number, minimum: number, { now, at }: Observation,
                             interruption: SleepInterruption | UnobservedInterruption): void {
    const id = active.id;
    const observedSleep = "suspendedAt" in interruption;
    const lastAt = observedSleep ? interruption.suspendedAt : interruption.lastObservedAt;
    this.clockOrigin = { sessionId: id, monotonicMs: now, recoveredMinimumMs: minimum };
    this.phaseAnchor = { sessionId: id, sequence: active.phaseSequence, at: now, carriedMs };
    const totals = this.phaseTotals(active, now);
    if (active.phase === "break") {
      const deadline = Date.parse(active.breakDeadlineAt!);
      const missed = interruption.unverifiedMs !== null && lastAt !== null && Date.parse(lastAt) < deadline && deadline <= at.getTime();
      this.appendEvent(`${id}:break-end:${active.phaseSequence}`, id, at, {
        kind: "break.ended", payload: { ...totals, startSequence: active.phaseSequence,
          reason: missed ? "missed-during-interruption" : observedSleep ? "interrupted-by-sleep" : "unobserved-interruption",
          effectiveAt: missed ? active.breakDeadlineAt! : lastAt ?? at.toISOString(), processedAt: interruption.observedAgainAt },
      }, "paused", null);
    }
    const sequence = this.appendEvent(randomUUID(), id, at,
      { kind: "session.paused", payload: { ...totals, interruption } }, "paused", null);
    this.phaseAnchor = { sessionId: id, sequence, at: now };
    this.saveCheckpoint(id, sequence, { now, at }, "transition", 0, minimum);
  }

  private unverifiedTime(id: string): UnverifiedTime | undefined {
    const row = this.db.prepare(`SELECT SUM(json_extract(payload, '$.interruption.unverifiedMs')) AS known,
      count(*) - count(json_extract(payload, '$.interruption.unverifiedMs')) AS unknown, count(*) AS gaps
      FROM session_events WHERE session_id = ? AND kind = 'session.paused'
      AND json_type(payload, '$.interruption') = 'object'`).get(id)!;
    if (row.gaps) return { knownMs: Number(row.known ?? 0), unknownIntervals: Number(row.unknown) };
  }

  rebuildSearch(): void {
    this.transaction("write", () => rebuildArchiveIndex(this.db));
  }

  snapshot(rawQuery: unknown): Snapshot {
    this.checkContinuity();
    if (rawQuery && typeof rawQuery === "object" && "view" in rawQuery &&
        ["sessions", "entries", "changes"].includes(String(rawQuery.view))) {
      return this.transaction("read", () => {
        const query = rawQuery as ArchiveSearchQuery;
        const searchPage = searchArchive(this.db, query);
        const notes = searchPage.hits.filter(hit => ["note", "caption"].includes(hit.events[0].kind)).map(hit => {
          const note = this.readNote(hit.id);
          if (query.search.trim()) {
            const bodies = new Set(hit.events.filter(event => event.textMatched).map(event => event.body));
            for (const version of note.versions) version.matchesSearch = bodies.has(version.body);
          }
          return note;
        });
        const pages = Math.max(1, Math.ceil(searchPage.total / query.pageSize));
        const archivePage = { pages, page: searchPage.page, total: searchPage.total, sessions: this.sessionOptions() };
        return { ...this.currentState(), notes, archivePage, searchPage };
      });
    }
    const options = rawQuery && typeof rawQuery === "object" ? rawQuery as Partial<ArchiveQuery> : null;
    const query = textField(options ? options.search : rawQuery, "search term", 200, true);
    if (!options) return this.transaction("read", () => this.readSnapshot(query));
    const { page, pageSize } = options;
    if (typeof page !== "number" || !Number.isSafeInteger(page) || page < 1 ||
        typeof pageSize !== "number" || ![10, 20, 50, 100].includes(pageSize)) throw new InputError("Invalid archive page.");
    const sessionId = options.sessionId == null ? null : uuid(options.sessionId);
    const { view = "notes", amendmentDate } = options;
    if (view !== "notes" && view !== "amendments") throw new InputError("Invalid archive view.");
    if (amendmentDate !== undefined && (typeof amendmentDate !== "string" ||
        !/^\d{4}-\d{2}-\d{2}$/.test(amendmentDate) || !Number.isFinite(Date.parse(amendmentDate)) ||
        new Date(amendmentDate).toISOString().slice(0, 10) !== amendmentDate)) throw new InputError("Invalid change date.");
    return this.transaction("read", () => this.readSnapshot(query, { page, pageSize, sessionId, view, amendmentDate }));
  }

  note(rawId: unknown): Note {
    return this.transaction("read", () => this.readNote(uuid(rawId)));
  }

  private readNote(id: string): Note {
    const row = this.db.prepare(`
      SELECT n.id, i.id AS imageId, n.session_id AS sessionId, s.title AS sessionTitle, n.body,
        n.created_at AS createdAt, COALESCE(n.updated_at, n.created_at) AS updatedAt
      FROM notes n JOIN sessions s ON s.id = n.session_id
      LEFT JOIN note_images i ON i.note_id = n.id WHERE n.id = ?
    `).get(id) as unknown as Omit<Note, "versions"> | undefined;
    if (!row) throw new InputError("This note is unavailable.");
    const history = this.db.prepare(`
      SELECT body, saved_at AS savedAt FROM note_versions
      WHERE note_id = ? ORDER BY id DESC
    `).all(id) as unknown as NoteVersion[];
    return {
      ...row,
      versions: [{ body: row.body, savedAt: row.updatedAt }, ...history],
    };
  }

  private readSnapshot(query: string, options?: PageOptions): Snapshot {
    const term = caseFold(query);
    const archive = options?.view === "amendments" ? this.readAmendments(term, options) : this.readNotes(term, options);
    return { ...this.currentState(), ...archive };
  }

  private currentState() {
    const active = this.active();
    const now = this.sleep?.suspended.now ?? Math.floor(this.monotonicNow());
    const deadline = this.breakDeadline(active, now);
    const origin = this.clockOrigin;
    const unverified = active ? this.unverifiedTime(active.id) : undefined;
    const clock = active && origin?.sessionId === active.id ? {
      ...this.phaseTotals(active, Math.min(now, deadline ?? now)),
      totalMs: (origin.recoveredMinimumMs ?? 0) + now - origin.monotonicMs + (unverified?.knownMs ?? 0),
      ...(unverified && { unverified }),
      ...(this.sleep && { frozen: true }),
      partial: origin.recoveredMinimumMs !== undefined,
    } : null;
    const draft = active ? this.readDraft(active.id) : null;
    return { active, draft, clock, breakRemainingMs: deadline === null ? null : Math.max(0, deadline - now) };
  }

  private archivePage(fromWhere: string, params: Record<string, string>, options: PageOptions) {
    const total = Number(this.db.prepare(`SELECT count(*) AS n ${fromWhere}`).get(params)!.n);
    const pages = Math.max(1, Math.ceil(total / options.pageSize));
    const page = Math.min(options.page, pages);
    return { total, page, pages, sessions: this.sessionOptions() };
  }

  private sessionOptions() {
    return this.db.prepare("SELECT id, title, started_at AS startedAt FROM sessions ORDER BY rowid DESC")
      .all() as unknown as { id: string; title: string; startedAt: string }[];
  }

  private readAmendments(term: string, options: PageOptions) {
    // Use the finish sequence so older edits without an explicit amendment payload are discoverable too.
    const source = `FROM sessions s JOIN session_events f ON f.session_id = s.id AND f.kind = 'session.finished'
      JOIN session_events e ON e.session_id = s.id AND e.sequence > f.sequence`;
    let conditions = `WHERE e.kind IN ('note.added', 'note.edited') AND ($term = ''
      OR instr(unicode_lower(json_extract(e.payload, '$.body')), $term) > 0
      OR instr(unicode_lower(json_extract(e.payload, '$.amendment.reason')), $term) > 0
      OR instr(unicode_lower(s.title), $term) > 0)`;
    const params: Record<string, string> = { term };
    if (options.sessionId) {
      conditions += " AND s.id = $sessionId";
      params.sessionId = options.sessionId;
    }
    if (options.amendmentDate) {
      conditions += " AND date(e.occurred_at, printf('%+d minutes', coalesce(e.utc_offset_minutes, 0))) = $day";
      params.day = options.amendmentDate;
    }
    const archivePage = this.archivePage(source + " " + conditions, params, options);
    const amendments = this.db.prepare(`
      SELECT e.id, s.id AS sessionId, s.title AS sessionTitle, e.sequence, e.occurred_at AS occurredAt,
        e.utc_offset_minutes AS utcOffsetMinutes, CASE e.kind WHEN 'note.edited' THEN 'correction' ELSE 'late-note' END AS kind,
        json_extract(e.payload, '$.body') AS body, json_extract(e.payload, '$.amendment.reason') AS reason,
        json_extract(original.payload, '$.body') AS originalBody
      ${source} LEFT JOIN session_events original ON e.kind = 'note.edited' AND original.session_id = s.id
        AND original.id = coalesce(json_extract(e.payload, '$.amendment.originalEventId'), json_extract(e.payload, '$.noteId'))
        AND original.kind = 'note.added'
      ${conditions} ORDER BY e.occurred_at DESC, e.rowid DESC LIMIT ? OFFSET ?
    `).all(params, options.pageSize, (archivePage.page - 1) * options.pageSize) as unknown as AmendmentResult[];
    return { notes: [], amendments, archivePage };
  }

  private readNotes(term: string, options?: PageOptions) {
    const source = "FROM notes n JOIN sessions s ON s.id = n.session_id";
    const conditions = `WHERE ($term = '' OR instr(unicode_lower(n.body), $term) > 0
      OR instr(unicode_lower(s.title), $term) > 0
      OR EXISTS (SELECT 1 FROM note_versions v
        WHERE v.note_id = n.id AND instr(unicode_lower(v.body), $term) > 0))` +
      (options?.sessionId ? " AND n.session_id = $sessionId" : "");
    const params: Record<string, string> = { term };
    if (options?.sessionId) params.sessionId = options.sessionId;
    const archivePage = options && this.archivePage(source + " " + conditions, params, options);
    const pageSize = options?.pageSize ?? 100;
    const offset = ((archivePage?.page ?? 1) - 1) * pageSize;
    const rows = this.db.prepare(`
      SELECT n.id, i.id AS imageId, n.session_id AS sessionId, s.title AS sessionTitle, n.body,
        n.created_at AS createdAt, COALESCE(n.updated_at, n.created_at) AS updatedAt,
        ($term <> '' AND instr(unicode_lower(n.body), $term) > 0) AS currentMatchesSearch
      ${source} LEFT JOIN note_images i ON i.note_id = n.id
      ${conditions} ORDER BY n.rowid DESC LIMIT ? OFFSET ?
    `).all(params, pageSize, offset);
    const noteRows = rows as unknown as (Omit<Note, "versions"> & { currentMatchesSearch: number })[];
    const notes: Note[] = [];
    if (noteRows.length) {
      const placeholders = noteRows.map(() => "?").join(", ");
      const history = this.db.prepare(`
        SELECT note_id AS noteId, body, saved_at AS savedAt,
          ($term <> '' AND instr(unicode_lower(body), $term) > 0) AS matched
        FROM note_versions
        WHERE note_id IN (${placeholders})
        ORDER BY id DESC
      `).all({ term }, ...noteRows.map(note => note.id)) as unknown as
        (NoteVersion & { noteId: string; matched: number })[];
      const byNote = new Map<string, NoteVersion[]>();
      for (const version of history) {
        const versions = byNote.get(version.noteId) ?? [];
        const entry: NoteVersion = { body: version.body, savedAt: version.savedAt };
        if (version.matched) entry.matchesSearch = true;
        versions.push(entry);
        byNote.set(version.noteId, versions);
      }
      for (const { currentMatchesSearch, ...note } of noteRows) {
        const current: NoteVersion = { body: note.body, savedAt: note.updatedAt };
        if (currentMatchesSearch) current.matchesSearch = true;
        notes.push({ ...note, versions: [current, ...(byNote.get(note.id) ?? [])] });
      }
    }
    return { notes, archivePage };
  }

  start(rawTitle: unknown): void {
    const title = textField(rawTitle, "session title", 120);
    const origin = this.transaction("write", () => {
      if (this.active()) throw new InputError("Finish the current session before starting another.");
      const sessionId = randomUUID();
      const at = new Date();
      const monotonicMs = Math.floor(this.monotonicNow());
      this.db.prepare("INSERT INTO sessions(id, title, started_at) VALUES (?, ?, ?)")
        .run(sessionId, title, at.toISOString());
      this.appendEvent(sessionId + ":start", sessionId, at,
        { kind: "session.started", payload: { title } }, "focus", 0);
      this.saveCheckpoint(sessionId, 1, { now: monotonicMs, at }, "transition", 0, 0);
      return { sessionId, monotonicMs };
    });
    this.clockOrigin = origin;
    this.phaseAnchor = { sessionId: origin.sessionId, sequence: 1, at: origin.monotonicMs };
  }

  changePhase(raw: unknown): void {
    const { sessionId: id, expectedSequence } = phaseTarget(raw);
    const { phase } = raw as Partial<PhaseChange>;
    if (phase !== "focus" && phase !== "paused") throw new InputError("Invalid phase change.");
    this.writeTimed((active, now, at) => {
      if (active?.id === id && active.phase === phase) return;
      checkTarget(active, id, expectedSequence);
      if (active.phase === "break") {
        if (phase !== "focus") throw new InputError("End the break before pausing.");
        this.endBreak(active, "early", now, at);
        return;
      }
      const sequence = this.appendEvent(randomUUID(), id, at, {
        kind: phase === "paused" ? "session.paused" : "session.resumed",
        payload: this.phaseTotals(active, now, true),
      }, phase, this.elapsed(id, now));
      this.phaseAnchor = { sessionId: id, sequence, at: now };
    });
  }

  startBreak(raw: unknown): void {
    const { sessionId, expectedSequence } = phaseTarget(raw);
    const { minutes } = raw as Partial<BreakRequest>;
    if (typeof minutes !== "number" || !Number.isSafeInteger(minutes) || minutes < 1) {
      throw new InputError("Enter a positive whole number of minutes.");
    }
    const durationMs = minutes * 60000;
    this.writeTimed((active, now, at) => {
      checkTarget(active, sessionId, expectedSequence);
      if (active.phase !== "focus") throw new InputError("Resume focus before starting a break.");
      const deadline = new Date(at.getTime() + durationMs);
      if (!Number.isFinite(deadline.getTime())) throw new InputError("This break duration is too long.");
      const sequence = this.appendEvent(randomUUID(), sessionId, at, {
        kind: "break.started", payload: { ...this.phaseTotals(active, now, true), durationMs, deadlineAt: deadline.toISOString() },
      }, "break", this.elapsed(sessionId, now));
      this.phaseAnchor = { sessionId, sequence, at: now, timer: { deadline: now + durationMs, overdueOnOpen: false } };
    });
  }

  finish(raw: unknown, prepared?: PreparedImage): void {
    const choice = typeof raw === "object" && raw !== null ? raw as Record<string, unknown> : null;
    const id = uuid(choice ? choice.sessionId : raw);
    const expected = choice ? draftRevision(choice.expectedRevision) : undefined;
    const action = choice ? choice.action : "empty";
    if (action !== "empty" && action !== "save" && action !== "discard") throw new InputError("Choose how to finish the session.");
    this.writeTimed((active, now, at) => {
      if (active?.id !== id) throw new InputError("That session is already closed or unavailable.");
      const draft = this.readDraft(id);
      if (expected !== undefined && draft.revision !== expected) {
        throw new InputError("The draft changed. Review it again before finishing.");
      }
      if (action === "empty" && draft.body !== "") throw new InputError("Save or clear the draft before finishing this session.");
      if (action === "save") {
        this.insertNote({ id: randomUUID(), sessionId: id, body: draft.body, imageId: choice?.imageId }, prepared, active, now, at);
      }
      const totals = active.phase === "break" ? this.endBreak(active, "finish", now, at) : this.phaseTotals(active, now, true);
      this.db.prepare(
        "UPDATE sessions SET finished_at = ? WHERE id = ? AND finished_at IS NULL"
      ).run(at.toISOString(), id);
      const unverified = this.unverifiedTime(id);
      this.appendEvent(id + ":finish", id, at, { kind: "session.finished", payload: { ...totals, ...(unverified && { unverified }) } },
        "finished", this.elapsed(id, now));
      this.db.prepare("DELETE FROM session_checkpoints WHERE session_id = ?").run(id);
      this.db.prepare("DELETE FROM note_drafts WHERE session_id = ?").run(id);
    });
    this.clockOrigin = null;
    this.phaseAnchor = null;
  }

  noteImage(id: string, thumbnail: boolean): { mime: string; bytes: Uint8Array } | undefined {
    const row = this.db.prepare(thumbnail
      ? "SELECT 'image/png' AS mime, thumbnail AS bytes FROM note_images WHERE id = ?"
      : "SELECT mime, bytes FROM note_images WHERE id = ?").get(uuid(id));
    if (row) return { mime: row.mime as string, bytes: row.bytes as Uint8Array };
  }

  readDraft(rawId: unknown): NoteDraft {
    const sessionId = uuid(rawId);
    const row = this.db.prepare(`
      SELECT COALESCE(d.revision, 0) AS revision, COALESCE(d.body, '') AS body
      FROM sessions s LEFT JOIN note_drafts d ON d.session_id = s.id
      WHERE s.id = ? AND s.finished_at IS NULL
    `).get(sessionId);
    if (!row) throw new InputError("That session is already closed or unavailable.");
    return { sessionId, revision: row.revision as number, body: row.body as string };
  }

  // Called under the write lock. Keep a revision even for cleared or submitted
  // text so an outstanding save from the other window cannot revive it.
  private replaceDraft(current: NoteDraft, expected: number, body: string): NoteDraft {
    if (current.revision !== expected) throw new InputError("The draft changed. Reload it before saving.");
    const revision = expected + 1;
    this.db.prepare(`INSERT INTO note_drafts(session_id, revision, body) VALUES (?, ?, ?)
      ON CONFLICT(session_id) DO UPDATE SET revision = excluded.revision, body = excluded.body`)
      .run(current.sessionId, revision, body);
    return { sessionId: current.sessionId, revision, body };
  }

  saveDraft(raw: unknown): NoteDraft {
    const { sessionId, expectedRevision, body } = (raw ?? {}) as Partial<DraftInput>;
    const expected = draftRevision(expectedRevision);
    if (typeof body !== "string" || body.length > 16000) throw new InputError("Enter a draft of up to 16000 characters.");
    return this.transaction("write", () => {
      const current = this.readDraft(sessionId);
      if (current.revision === expected + 1 && current.body === body) return current;
      return this.replaceDraft(current, expected, body);
    });
  }

  addNote(raw: unknown, prepared?: PreparedImage): void {
    this.writeTimed((active, now, at) => this.insertNote(raw, prepared, active, now, at));
  }

  private insertNote(raw: unknown, prepared: PreparedImage | undefined, active: Session | null, now: number, at: Date): void {
    if (!raw || typeof raw !== "object") throw new InputError("Enter a note first.");
    const fields = raw as Record<string, unknown>;
    const id = uuid(fields.id);
    const sessionId = uuid(fields.sessionId);
    const imageId = fields.imageId === undefined ? undefined : uuid(fields.imageId);
    const expectedDraft = fields.draftRevision === undefined ? undefined : draftRevision(fields.draftRevision);
    const body = textField(fields.body, "note", 16000, imageId !== undefined);
    const original = this.db.prepare(`
      SELECT n.session_id, i.id AS imageId,
        COALESCE(
          (SELECT v.body FROM note_versions v WHERE v.note_id = n.id ORDER BY v.id LIMIT 1),
          n.body
        ) AS body
      FROM notes n LEFT JOIN note_images i ON i.note_id = n.id WHERE n.id = ?
    `).get(id);
    if (original) {
      if (original.session_id === sessionId &&
          original.body === body && original.imageId === (imageId ?? null)) return;
      throw new InputError("This note ID already belongs to a different entry.");
    }
    if (expectedDraft !== undefined) this.replaceDraft(this.readDraft(sessionId), expectedDraft, "");
    const result = this.db.prepare(`
      INSERT INTO notes(id, session_id, body, created_at)
      SELECT ?, id, ?, ? FROM sessions WHERE id = ? AND finished_at IS NULL
    `).run(id, body, at.toISOString(), sessionId);
    if (!result.changes) throw new InputError("This session has finished. Your text is still in the editor.");
    if (imageId) {
      if (prepared?.id !== imageId) throw new InputError("Attach the image again before saving.");
      this.db.prepare(`INSERT INTO note_images(id,note_id,mime,width,height,sha256,bytes,thumbnail)
        VALUES (?,?,?,?,?,?,?,?)`).run(imageId, id, prepared.mime, prepared.width, prepared.height,
          prepared.sha256, prepared.bytes, prepared.thumbnail);
    }
    const elapsedMs = this.elapsed(sessionId, now);
    this.appendEvent(id, sessionId, at, { kind: "note.added", payload: { noteId: id, body, imageId } },
      active!.phase, elapsedMs);
  }

  addLateNote(raw: unknown): void {
    if (!raw || typeof raw !== "object") throw new InputError("Enter a late note first.");
    const fields = raw as Record<string, unknown>;
    const id = uuid(fields.id);
    const sessionId = uuid(fields.sessionId);
    const body = textField(fields.body, "late note", 16000);
    const reason = optionalReason(fields.reason);
    this.transaction("write", () => {
      const session = this.db.prepare("SELECT finished_at FROM sessions WHERE id = ?").get(sessionId);
      if (!session?.finished_at) throw new InputError("Choose a finished session for a late note.");
      const prior = this.db.prepare(`SELECT session_id, kind, json_extract(payload, '$.amendment.kind') AS amendment,
        json_extract(payload, '$.body') AS body, json_extract(payload, '$.amendment.reason') AS reason
        FROM session_events WHERE id = ?`).get(id);
      if (prior) {
        if (prior.session_id === sessionId && prior.kind === "note.added" && prior.amendment === "late-note" &&
            prior.body === body && prior.reason === (reason ?? null)) return;
        throw new InputError("This ID already belongs to a different entry.");
      }
      this.appendEvent(id, sessionId, new Date(), {
        kind: "note.added", payload: { noteId: id, body, amendment: { kind: "late-note", reason } },
      }, "finished", null);
    });
  }

  editNote(raw: unknown): void {
    if (!raw || typeof raw !== "object") throw new InputError("Enter a note first.");
    const fields = raw as Record<string, unknown>;
    const id = uuid(fields.id);
    const targetSession = fields.sessionId === undefined ? undefined : uuid(fields.sessionId);
    const reason = optionalReason(fields.reason);
    const expectedUpdatedAt = textField(fields.expectedUpdatedAt, "note version", 40);

    this.writeTimed((active, now, at) => {
      const existing = this.db.prepare(`
        SELECT n.body, n.created_at, n.updated_at, n.session_id, s.finished_at, i.id AS imageId
        FROM notes n JOIN sessions s ON s.id = n.session_id LEFT JOIN note_images i ON i.note_id = n.id WHERE n.id = ?
      `).get(id);
      if (!existing || (targetSession && targetSession !== existing.session_id)) throw new InputError("This note is unavailable in that session.");
      if (reason && !existing.finished_at) throw new InputError("Reasons apply to corrections after a session finishes.");
      const body = textField(fields.body, "note", 16000, existing.imageId !== null);
      const currentVersion = existing.updated_at ?? existing.created_at;
      if (existing.body === body) {
        if (reason) {
          const previous = this.db.prepare(`SELECT json_extract(payload, '$.amendment.reason') AS reason
            FROM session_events WHERE session_id = ? AND kind = 'note.edited' AND json_extract(payload, '$.noteId') = ?
            ORDER BY sequence DESC LIMIT 1`).get(existing.session_id, id);
          if (previous?.reason !== reason) throw new InputError("Change the note text to save a correction with a reason.");
        }
        return;
      }
      if (currentVersion !== expectedUpdatedAt) {
        throw new InputError("This note changed elsewhere. Reload it before saving your edit.");
      }

      const currentTime = Date.parse(currentVersion);
      const updatedAt = new Date(Math.max(at.getTime(), currentTime + 1)).toISOString();
      const previous = this.db.prepare(
        "INSERT INTO note_versions(note_id, body, saved_at) VALUES (?, ?, ?)"
      ).run(id, existing.body, currentVersion);
      this.db.prepare("UPDATE notes SET body = ?, updated_at = ? WHERE id = ?").run(body, updatedAt, id);
      const sessionId = existing.session_id as string;
      const elapsedMs = existing.finished_at ? null : this.elapsed(sessionId, now);
      const phase = existing.finished_at ? "finished" : active!.phase;
      const amendment: AmendmentLink | undefined = existing.finished_at ? { kind: "correction", originalEventId: id, reason } : undefined;
      this.appendEvent(id + ":edit:" + previous.lastInsertRowid, sessionId, at,
        { kind: "note.edited", payload: { noteId: id, body, amendment } }, phase, elapsedMs);
    });
  }

  close(): void {
    this.db.close();
  }
}
