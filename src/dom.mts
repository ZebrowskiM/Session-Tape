export function element<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing UI element: ${id}`);
  return node as T;
}

// Use the offset captured with the event, even if the archive is opened in another time zone.
export function amendmentTime(utc: string, offset: number | null): HTMLTimeElement {
  const time = document.createElement("time");
  time.dateTime = utc;
  const local = new Date(Date.parse(utc) + (offset ?? 0) * 60_000).toISOString();
  const minutes = Math.abs(offset ?? 0);
  const zone = offset === null ? "UTC (original offset unknown)" : "UTC" + (offset < 0 ? "−" : "+") +
    String(Math.floor(minutes / 60)).padStart(2, "0") + ":" + String(minutes % 60).padStart(2, "0");
  time.textContent = local.slice(0, 10) + " " + local.slice(11, 19) + " " + zone;
  return time;
}
