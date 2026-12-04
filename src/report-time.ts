import type { SessionEvent } from "./contracts";

export function formatRecordedTimestamp(occurredAt: string, utcOffsetMinutes: number | null): string {
  const utc = new Date(occurredAt).toISOString();
  if (utcOffsetMinutes === null) return `UTC ${utc} · recorded offset unknown`;
  const local = new Date(Date.parse(utc) + utcOffsetMinutes * 60_000).toISOString().replace(/Z$/, "");
  const minutes = Math.abs(utcOffsetMinutes);
  const sign = utcOffsetMinutes < 0 ? "−" : "+";
  const zone = `UTC${sign}${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
  return `UTC ${utc} · recorded ${local} ${zone}`;
}

function formatElapsed(elapsedMs: number): string {
  if (elapsedMs < 1_000) return `${Math.round(elapsedMs)} ms`;
  if (elapsedMs < 60_000) return `${Number((elapsedMs / 1_000).toFixed(2))} s`;
  const seconds = Math.floor(elapsedMs / 1_000);
  const hours = Math.floor(seconds / 3_600);
  const minutes = Math.floor((seconds % 3_600) / 60);
  const remainder = seconds % 60;
  if (hours) return `${hours}h ${minutes}m ${remainder}s`;
  return `${minutes}m ${remainder}s`;
}

export function formatSessionEventTime(event: Pick<SessionEvent, "occurredAt" | "utcOffsetMinutes" | "elapsedMs">): string {
  const elapsed = event.elapsedMs === null ? "unknown" : formatElapsed(event.elapsedMs);
  return `${formatRecordedTimestamp(event.occurredAt, event.utcOffsetMinutes)} · elapsed ${elapsed}`;
}
