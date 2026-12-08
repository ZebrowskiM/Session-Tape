import type { SessionReportSnapshot } from "./contracts";
import { reportContent, type ReportEntry } from "./report-content.mjs";

// CommonMark indented code blocks preserve user wording, including fences, HTML and links.
function literal(text: string): string {
  return text.replace(/\r\n?/g, "\n").split("\n").map(line => "    " + line).join("\n");
}

export function renderMarkdownReport(report: SessionReportSnapshot, options: { includeImages: boolean }) {
  const { session, counts } = report;
  const content = reportContent(report, options.includeImages);
  const sections = [
    "# Session report", "Session title", literal(session.title), "Session ID", literal(session.id),
    `Started (UTC): ${new Date(session.startedAt).toISOString()}  \nFinished (UTC): ${new Date(session.finishedAt).toISOString()}`,
    `Original events: ${counts.originalEvents} · Original notes: ${counts.originalNotes} · Amendments: ${counts.amendments} · Attachments: ${counts.attachments}`,
    "## Recorded time",
    content.times.map(([name, value]) => `- ${name}: ${value}`).join("\n"),
    "## Original timeline",
  ];

  function appendEvent(entry: ReportEntry): void {
    sections.push(`<a id="event-${entry.sequence}"></a>`, `### Event ${entry.sequence} · ${entry.label}`,
      entry.time, entry.phase, "Event ID", literal(entry.id));
    if (entry.originalSequence !== undefined) sections.push(`Original entry: [Event ${entry.originalSequence}](#event-${entry.originalSequence})`);
    if (entry.body !== undefined) sections.push("Entry text", entry.body ? literal(entry.body) : "(No caption)");
    if (entry.reason) sections.push("Reason", literal(entry.reason));
    if (entry.image) sections.push(`[Open attached image (${entry.image.width} × ${entry.image.height})](${entry.image.path})`);
    if (entry.imageOmitted) sections.push("Image omitted from this report.");
    if (entry.detail) sections.push(entry.detail);
  }
  for (const entry of content.originalEvents) appendEvent(entry);
  sections.push("## Amendments after finish");
  if (!content.amendments.length) sections.push("No amendments recorded.");
  for (const entry of content.amendments) appendEvent(entry);
  return { markdown: sections.join("\n\n") + "\n", assets: content.assets };
}
