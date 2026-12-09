import { TextReader, Uint8ArrayReader, ZipWriter } from "@zip.js/zip.js";
import { saveReport, type ChooseReportDestination } from "./report-export";
import { renderMarkdownReport } from "./report-markdown.mjs";
import { readReportImage } from "./report-image";
import type { Store } from "./store";

export function exportMarkdownZip(db: Pick<Store, "reportSnapshot" | "noteImage">, input: unknown, chooseDestination: ChooseReportDestination) {
  return saveReport(db, input, ".zip", chooseDestination, async (file, snapshot, includeImages) => {
    const report = renderMarkdownReport(snapshot, { includeImages });
    const attachments = new Map(snapshot.attachments.map(image => [image.id, image]));
    const output = new WritableStream<Uint8Array>({ write: chunk => file.writeFile(chunk) });
    const zip = new ZipWriter(output, { useWebWorkers: false });
    await zip.add("report.md", new TextReader(report.markdown));
    for (const asset of report.assets) {
      const image = readReportImage(db, attachments.get(asset.imageId));
      await zip.add(asset.path, new Uint8ArrayReader(image.bytes), { level: 0 });
    }
    await zip.close();
  });
}
