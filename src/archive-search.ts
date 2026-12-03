import { createHash } from "node:crypto";
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import type { ArchiveHit, ArchiveSearchQuery, SearchCursor, SearchEvent, SearchKind } from "./contracts";
import { InputError } from "./input-error";

const indexedKinds = "'session.started','note.added','note.edited'";
const indexEvents = `INSERT INTO archive_fts(eventId, terms)
  SELECT id, search_fold(coalesce(json_extract(payload,'$.title'),json_extract(payload,'$.body'),'') ||
    char(10) || coalesce(json_extract(payload,'$.amendment.reason'),''))
  FROM session_events WHERE kind IN (${indexedKinds})`;

export function searchFold(value: string): string {
  return value.normalize("NFC").toLowerCase().replace(/ς/g, "σ").normalize("NFC");
}

export function rebuildArchiveIndex(db: DatabaseSync): void {
  // Both the schema change and the backfill run inside the caller's write transaction.
  db.exec("DROP TABLE IF EXISTS archive_fts");
  db.exec("CREATE VIRTUAL TABLE archive_fts USING fts5(eventId UNINDEXED, terms, tokenize='unicode61 remove_diacritics 2')");
  db.exec(indexEvents);
}

export function indexArchiveEvent(db: DatabaseSync, id: string): void {
  db.prepare(indexEvents + " AND id = ?").run(id);
}

function day(value: unknown): string | null {
  if (value == null || value === "") return null;
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(value)) ||
      new Date(value).toISOString().slice(0, 10) !== value) throw new InputError("Choose a valid search date.");
  return value;
}

export function searchArchive(db: DatabaseSync, query: ArchiveSearchQuery) {
  const { view, pageSize, type = "all", zone = "recorded", sessionId = null, cursor } = query;
  if (!["entries", "sessions", "changes"].includes(view) || ![10, 20, 50, 100].includes(pageSize) ||
      !["all", "note", "caption", "correction", "late-note"].includes(type) || !["recorded", "local", "utc"].includes(zone) ||
      typeof query.search !== "string" || query.search.length > 200 ||
      (sessionId !== null && (typeof sessionId !== "string" || !/^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i.test(sessionId)))) {
    throw new InputError("Invalid archive search filters.");
  }
  const from = day(query.from), to = day(query.to);
  if (from && to && from > to) throw new InputError("The end date must be on or after the start date.");
  const term = searchFold(query.search.trim());
  const key = createHash("sha256").update(JSON.stringify([view, term, type, zone, sessionId, from, to, pageSize])).digest("hex");
  if (cursor != null && (cursor.key !== key || typeof cursor.at !== "string" || !Number.isFinite(Date.parse(cursor.at)) ||
      typeof cursor.id !== "string" || !cursor.id.length || cursor.id.length > 150 ||
      !Number.isSafeInteger(cursor.revision) || !Number.isSafeInteger(cursor.page) || cursor.page < 2)) {
    throw new InputError("The search filters changed. Return to the first page.");
  }
  const revision = Number(db.prepare("SELECT coalesce(max(rowid),0) AS n FROM session_events").get()!.n);
  const after = cursor?.revision === revision ? cursor : null;
  const page = after?.page ?? 1;
  const params: Record<string, SQLInputValue> = {};
  // Operators and punctuation are literal input. Plain words also match across a document, in any order.
  let matched = "";
  if (term) {
    params.term = term;
    const words = /^[\p{L}\p{M}\p{N}\s]+$/u.test(term);
    if (words) params.match = term.split(/\s+/u).map(word => '"' + word + '"').join(" AND ");
    matched = `matched AS MATERIALIZED (SELECT eventId FROM archive_fts WHERE instr(terms, $term) > 0
      ${words ? "UNION SELECT eventId FROM archive_fts WHERE archive_fts MATCH $match" : ""}),`;
  }
  if (term && view !== "sessions") {
    matched += `eligible AS (SELECT eventId FROM matched UNION SELECT e.id
      FROM sessions s CROSS JOIN session_events e ON e.session_id = s.id
      WHERE s.id || ':start' IN (SELECT eventId FROM matched) AND e.kind IN ('note.added','note.edited')),`;
  }
  const conditions = [view === "sessions" ? "e.kind = 'session.started'" : "e.kind IN ('note.added','note.edited')"];
  if (sessionId) { conditions.push("e.session_id = $session"); params.session = sessionId; }
  const dateColumn = zone === "utc" ? "date(e.occurred_at)" : zone === "local" ? "date(e.occurred_at,'localtime')"
    : "date(e.occurred_at,printf('%+d minutes',coalesce(e.utc_offset_minutes,0)))";
  if (from) { conditions.push(dateColumn + " >= $from"); params.from = from; }
  if (to) { conditions.push(dateColumn + " <= $to"); params.to = to; }
  const types = [];
  if (view === "changes") types.push("kind IN ('correction','late-note')");
  if (view !== "sessions" && type !== "all") { types.push("kind = $type"); params.type = type; }

  // Sequence, not wall time, determines which side of Finish owns a revision.
  const source = `WITH ${matched} documents AS (
    SELECT e.id, e.session_id AS sessionId, s.title AS sessionTitle, e.occurred_at AS occurredAt,
      e.utc_offset_minutes AS utcOffsetMinutes, e.sequence, json_extract(e.payload,'$.noteId') AS noteId,
      CASE WHEN e.kind = 'session.started' THEN 'session'
        WHEN e.sequence > f.sequence THEN CASE e.kind WHEN 'note.edited' THEN 'correction' ELSE 'late-note' END
        WHEN i.id IS NOT NULL THEN 'caption' ELSE 'note' END AS kind,
      coalesce(json_extract(e.payload,'$.body'),s.title) AS body, json_extract(e.payload,'$.amendment.reason') AS reason,
      ${term ? "e.id IN (SELECT eventId FROM matched)" : "0"} AS textMatched,
      CASE WHEN e.kind = 'note.edited' AND e.sequence > f.sequence THEN
        (SELECT json_extract(o.payload,'$.body') FROM session_events o WHERE o.id = json_extract(e.payload,'$.noteId')
          AND o.session_id = e.session_id) END AS originalBody, i.id AS imageId
    FROM ${term ? `${view === "sessions" ? "matched" : "eligible"} m CROSS JOIN session_events e ON e.id = m.eventId` : "session_events e"}
      JOIN sessions s ON s.id = e.session_id
      LEFT JOIN session_events f ON f.id = e.session_id || ':finish'
      LEFT JOIN note_images i ON i.note_id = json_extract(e.payload,'$.noteId')
    WHERE ${conditions.join(" AND ")}
  ), hits AS MATERIALIZED (
    SELECT *, CASE WHEN kind IN ('note','caption') THEN noteId ELSE id END AS groupId
    FROM documents ${types.length ? "WHERE " + types.join(" AND ") : ""}
  ), groups AS (
    SELECT groupId, max(occurredAt) AS at FROM hits GROUP BY groupId
  ), counted AS (
    SELECT *, count(*) OVER () AS total FROM groups
  ), page AS (
    SELECT * FROM counted ${after ? "WHERE (at, groupId) < ($at, $id)" : ""}
    ORDER BY at DESC, groupId DESC LIMIT $limit
  )`;
  if (after) { params.at = after.at; params.id = after.id; }
  params.limit = pageSize + 1;
  const rows = db.prepare(source + `
    SELECT h.*, p.at, p.total FROM page p JOIN hits h ON h.groupId = p.groupId
    ORDER BY p.at DESC, p.groupId DESC, h.sequence DESC`).all(params) as unknown as
    (SearchEvent & { groupId: string; at: string; total: number; kind: SearchKind })[];
  const groups = new Map<string, ArchiveHit>();
  for (const { groupId, at, total: _total, ...event } of rows) {
    let hit = groups.get(groupId);
    if (!hit) {
      hit = { id: groupId, at, events: [] };
      groups.set(groupId, hit);
    }
    hit.events.push(event);
  }
  const hits = [...groups.values()].slice(0, pageSize);
  const last = hits.at(-1);
  const next: SearchCursor | null = last && groups.size > pageSize
    ? { key, at: last.at, id: last.id, revision, page: page + 1 } : null;
  return { hits, next, reset: !!cursor && !after, page, total: rows[0]?.total ?? 0 };
}
