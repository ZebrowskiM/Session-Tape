import type { SessionEvent, SessionReportSnapshot } from "./contracts";
import { formatElapsed, formatSessionEventTime } from "./report-time.mjs";

const eventLabels: Record<SessionEvent["kind"], string> = {
  "session.started": "Session started",
  "session.paused": "Session paused",
  "session.resumed": "Session resumed",
  "break.started": "Break started",
  "break.ended": "Break ended",
  "session.finished": "Session finished",
  "note.added": "Note added",
  "note.edited": "Note edited",
};

// CommonMark indented code blocks preserve user wording, including fences, HTML and links.
function literal(text: string): string {
  return text.replace(/\r\n?/g, "\n").split("\n").map(line => "    " + line).join("\n");
}

export function renderMarkdownReport(report: SessionReportSnapshot, options: { includeImages: boolean }) {
  const { session, timing, counts } = report;
  const images = new Map(report.attachments.map(image => [image.id, image]));
  const assets = new Map<string, { imageId: string; path: string }>();
  const eventNumbers = new Map<string, number>();
  const gap = timing.unverified;
  const sections = [
    "# Session report", "Session title", literal(session.title), "Session ID", literal(session.id),
    `Started (UTC): ${new Date(session.startedAt).toISOString()}  \nFinished (UTC): ${new Date(session.finishedAt).toISOString()}`,
    `Original events: ${counts.originalEvents} · Original notes: ${counts.originalNotes} · Amendments: ${counts.amendments} · Attachments: ${counts.attachments}`,
    "## Recorded time",
    [
      `- Focus: ${formatElapsed(timing.focusMs)}`,
      `- Paused: ${formatElapsed(timing.pausedMs)}`,
      `- Break: ${formatElapsed(timing.breakMs)}`,
      `- Elapsed at finish: ${formatElapsed(timing.elapsedMs)}`,
      gap ? `- Unverified time: ${formatElapsed(gap.knownMs)} known · intervals of unknown duration: ${gap.unknownIntervals}`
        : "- Unverified time: no gap summary recorded",
    ].join("\n"),
    "## Original timeline",
  ];

  function imageLink(id: string, sequence: number): string {
    if (!options.includeImages) return "Image omitted from this report.";
    const image = images.get(id);
    if (!image) throw new Error("An image referenced by the report is missing.");
    const path = assets.get(id)?.path ?? `assets/image-${sequence}.${image.mime === "image/png" ? "png" : "jpg"}`;
    assets.set(id, { imageId: id, path });
    return `[Open attached image (${image.width} × ${image.height})](${path})`;
  }

  function appendEvent(event: SessionEvent): void {
    const note = event.kind === "note.added" || event.kind === "note.edited" ? event.payload : undefined;
    const amendment = note?.amendment;
    let label = eventLabels[event.kind];
    if (amendment) label = amendment.kind === "correction" ? "Correction" : "Late note";
    sections.push(`<a id="event-${event.sequence}"></a>`, `### Event ${event.sequence} · ${label}`,
      formatSessionEventTime(event), `Phase: ${event.phase ?? "unknown"} · Sequence: ${event.sequenceSource}`,
      "Event ID", literal(event.id));

    if (event.kind === "note.edited") {
      const target = amendment?.kind === "correction" ? amendment.originalEventId : event.payload.noteId;
      const original = eventNumbers.get(target);
      if (original === undefined) throw new Error("The original event for an edit is missing from the report.");
      sections.push(`Original entry: [Event ${original}](#event-${original})`);
    }
    eventNumbers.set(event.id, event.sequence);

    if (note) {
      sections.push("Entry text", note.body ? literal(note.body) : "(No caption)");
      if (amendment?.reason) sections.push("Reason", literal(amendment.reason));
      if (note.imageId) sections.push(imageLink(note.imageId, event.sequence));
    } else if (event.kind === "session.paused" && event.payload.interruption) {
      sections.push(`Interruption: ${event.payload.interruption.observation} · Unverified time: ${formatElapsed(event.payload.interruption.unverifiedMs)}`);
    } else if (event.kind === "break.started") {
      sections.push(`Planned break: ${formatElapsed(event.payload.durationMs)}`);
    } else if (event.kind === "break.ended") {
      sections.push(`Break end reason: ${event.payload.reason}`);
    }
  }

  for (const event of report.originalEvents) appendEvent(event);
  sections.push("## Amendments after finish");
  if (!report.amendments.length) sections.push("No amendments recorded.");
  for (const event of report.amendments) appendEvent(event);
  return { markdown: sections.join("\n\n") + "\n", assets: [...assets.values()] };
}
