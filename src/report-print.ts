import type { SessionReportSnapshot } from "./contracts";
import { reportContent, type ReportEntry } from "./report-content.mjs";

function escape(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

function eventBlock(entry: ReportEntry): string {
  const lines = [
    `<article><header><h3 id="event-${entry.sequence}">Event ${entry.sequence} · ${escape(entry.label)}</h3>`,
    `<p>${escape(entry.time)}<br>${escape(entry.phase)}<br>Event ID: ${escape(entry.id)}</p></header>`,
  ];
  if (entry.originalSequence !== undefined) lines.push(`<p class="reference">Original entry: <a href="#event-${entry.originalSequence}">Event ${entry.originalSequence}</a></p>`);
  if (entry.body !== undefined) lines.push(`<p class="literal">${escape(entry.body) || "(No caption)"}</p>`);
  if (entry.reason) lines.push(`<p class="literal"><strong>Reason</strong><br>${escape(entry.reason)}</p>`);
  if (entry.image) lines.push(`<img src="${entry.image.path}" alt="Attached image (${entry.image.width} × ${entry.image.height})">`);
  if (entry.imageOmitted) lines.push("<p>Image omitted from this report.</p>");
  if (entry.detail) lines.push(`<p>${escape(entry.detail)}</p>`);
  lines.push("</article>");
  return lines.join("\n");
}

export function renderPrintDocument(report: SessionReportSnapshot, includeImages: boolean) {
  const { counts, session } = report;
  const content = reportContent(report, includeImages);
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Session report</title>
<link rel="stylesheet" href="report-print.css"></head><body>
<h1>Session report</h1><h2 class="literal">${escape(session.title)}</h2>
<p>Session ID: ${escape(session.id)}<br>Started (UTC): ${new Date(session.startedAt).toISOString()}<br>Finished (UTC): ${new Date(session.finishedAt).toISOString()}</p>
<p>Original events: ${counts.originalEvents} · Original notes: ${counts.originalNotes} · Amendments: ${counts.amendments} · Attachments: ${counts.attachments}</p>
<h2>Recorded time</h2><ul>${content.times.map(([name, value]) => `<li>${name}: ${escape(value)}</li>`).join("")}</ul>
<h2>Original timeline</h2>${content.originalEvents.map(eventBlock).join("\n")}
<h2>Amendments after finish</h2>${content.amendments.map(eventBlock).join("\n") || "<p>No amendments recorded.</p>"}
</body></html>`;
  return { html, assets: content.assets };
}
