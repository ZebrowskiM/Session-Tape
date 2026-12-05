import type { SessionEvent } from "./contracts";

export type TimestampMode = "recorded" | "utc" | "local";

function formatOffsetTimestamp(utc: string, offsetMinutes: number, label: "recorded" | "Local"): string {
  const displayed = new Date(Date.parse(utc) + offsetMinutes * 60_000).toISOString().replace(/Z$/, "");
  const minutes = Math.abs(offsetMinutes);
  const sign = offsetMinutes < 0 ? "−" : "+";
  const zone = `UTC${sign}${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
  return `${label} ${displayed} ${zone}`;
}

export function formatRecordedTimestamp(occurredAt: string, utcOffsetMinutes: number | null): string {
  const utc = new Date(occurredAt).toISOString();
  if (utcOffsetMinutes === null) return `UTC ${utc} · recorded offset unknown`;
  return `UTC ${utc} · ${formatOffsetTimestamp(utc, utcOffsetMinutes, "recorded")}`;
}

export function formatDisplayedTimestamp(
  occurredAt: string,
  recordedOffsetMinutes: number | null,
  mode: TimestampMode,
  localOffsetMinutes = -new Date(occurredAt).getTimezoneOffset(),
): string {
  const utc = new Date(occurredAt).toISOString();
  if (mode === "utc") return `UTC ${utc}`;
  if (mode === "local") return formatOffsetTimestamp(utc, localOffsetMinutes, "Local");
  return recordedOffsetMinutes === null
    ? `UTC ${utc} · recorded offset unknown`
    : `UTC ${utc} · ${formatOffsetTimestamp(utc, recordedOffsetMinutes, "recorded")}`;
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
