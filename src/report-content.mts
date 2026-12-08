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

export function reportContent(report: SessionReportSnapshot, includeImages: boolean) {
  const { timing } = report;
  const gap = timing.unverified;
  const times = [
    ["Focus", formatElapsed(timing.focusMs)], ["Paused", formatElapsed(timing.pausedMs)],
    ["Break", formatElapsed(timing.breakMs)], ["Elapsed at finish", formatElapsed(timing.elapsedMs)],
    ["Unverified time", gap ? `${formatElapsed(gap.knownMs)} known · intervals of unknown duration: ${gap.unknownIntervals}`
      : "no gap summary recorded"],
  ];
  const attachments = new Map(report.attachments.map(image => [image.id, image]));
  const assets = new Map<string, { imageId: string; path: string }>();
  const eventNumbers = new Map<string, number>();

  function describeEvent(event: SessionEvent) {
    const note = event.kind === "note.added" || event.kind === "note.edited" ? event.payload : undefined;
    const amendment = note?.amendment;
    let label = eventLabels[event.kind];
    if (amendment) label = amendment.kind === "correction" ? "Correction" : "Late note";
    let originalSequence: number | undefined;
    if (event.kind === "note.edited") {
      const target = amendment?.kind === "correction" ? amendment.originalEventId : event.payload.noteId;
      originalSequence = eventNumbers.get(target);
      if (originalSequence === undefined) throw new Error("The original event for an edit is missing from the report.");
    }
    eventNumbers.set(event.id, event.sequence);
    let image: { path: string; width: number; height: number } | undefined;
    if (note?.imageId && includeImages) {
      const attachment = attachments.get(note.imageId);
      if (!attachment) throw new Error("An image referenced by the report is missing.");
      const path = assets.get(attachment.id)?.path ?? `assets/image-${event.sequence}.${attachment.mime === "image/png" ? "png" : "jpg"}`;
      assets.set(attachment.id, { imageId: attachment.id, path });
      image = { path, width: attachment.width, height: attachment.height };
    }
    let detail: string | undefined;
    if (event.kind === "session.paused" && event.payload.interruption) {
      detail = `Interruption: ${event.payload.interruption.observation} · Unverified time: ${formatElapsed(event.payload.interruption.unverifiedMs)}`;
    } else if (event.kind === "break.started") {
      detail = `Planned break: ${formatElapsed(event.payload.durationMs)}`;
    } else if (event.kind === "break.ended") {
      detail = `Break end reason: ${event.payload.reason}`;
    }
    return {
      id: event.id, sequence: event.sequence, label, time: formatSessionEventTime(event),
      phase: `Phase: ${event.phase ?? "unknown"} · Sequence: ${event.sequenceSource}`,
      originalSequence, body: note?.body, reason: amendment?.reason, image,
      imageOmitted: Boolean(note?.imageId && !includeImages), detail,
    };
  }

  const originalEvents = report.originalEvents.map(describeEvent);
  const amendments = report.amendments.map(describeEvent);
  return { times, originalEvents, amendments, assets: [...assets.values()] };
}

export type ReportEntry = ReturnType<typeof reportContent>["originalEvents"][number];
