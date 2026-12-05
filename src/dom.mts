import { formatDisplayedTimestamp, type TimestampMode } from "./report-time.mjs";

export function element<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing UI element: ${id}`);
  return node as T;
}

// Use the offset captured with the event, even if the archive is opened in another time zone.
export function amendmentTime(utc: string, offset: number | null, mode: TimestampMode = "recorded"): HTMLTimeElement {
  const time = document.createElement("time");
  time.dateTime = utc;
  time.textContent = formatDisplayedTimestamp(utc, offset, mode);
  return time;
}
