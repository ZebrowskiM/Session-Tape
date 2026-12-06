import { createHash, randomUUID } from "node:crypto";
import { open, rename, rm } from "node:fs/promises";
import { basename, dirname, extname, join } from "node:path";
import { TextReader, Uint8ArrayReader, ZipWriter } from "@zip.js/zip.js";
import type { ReportExportResult } from "./contracts";
import { InputError } from "./input-error";
import { renderMarkdownReport } from "./report-markdown.mjs";
import type { Store } from "./store";

export async function exportMarkdownZip(
  db: Pick<Store, "reportSnapshot" | "noteImage">,
  input: unknown,
  chooseDestination: () => Promise<{ canceled: boolean; filePath: string }>,
): Promise<ReportExportResult> {
  const { sessionId, includeImages, expectedEventCount } = (input ?? {}) as {
    sessionId?: unknown; includeImages?: unknown; expectedEventCount?: unknown;
  };
  if (typeof includeImages !== "boolean") throw new InputError("Choose whether to include images.");
  const snapshot = db.reportSnapshot(sessionId);
  // Finished sessions only change by appending amendments. Pin Save to the events the reader previewed.
  if (expectedEventCount !== undefined && expectedEventCount !== snapshot.counts.originalEvents + snapshot.counts.amendments) {
    return { status: "changed" };
  }
  const { canceled, filePath } = await chooseDestination();
  if (canceled) return { status: "canceled" };
  if (extname(filePath).toLowerCase() !== ".zip") throw new InputError("Choose a filename ending in .zip.");

  const report = renderMarkdownReport(snapshot, { includeImages });
  const attachments = new Map(snapshot.attachments.map(image => [image.id, image]));
  // Publish with one same-directory rename only after the ZIP directory and all bytes are on disk.
  const staging = join(dirname(filePath), `.session-tape-${randomUUID()}.tmp`);
  const file = await open(staging, "wx", 0o600);
  try {
    try {
      const output = new WritableStream<Uint8Array>({ write: chunk => file.writeFile(chunk) });
      const zip = new ZipWriter(output, { useWebWorkers: false });
      await zip.add("report.md", new TextReader(report.markdown));
      for (const asset of report.assets) {
        const expected = attachments.get(asset.imageId);
        const image = db.noteImage(asset.imageId, false);
        if (!expected || !image || image.mime !== expected.mime || image.bytes.length !== expected.byteLength ||
            createHash("sha256").update(image.bytes).digest("hex") !== expected.sha256) {
          throw new InputError("An image changed or is unavailable. Export the session again.");
        }
        await zip.add(asset.path, new Uint8ArrayReader(image.bytes), { level: 0 });
      }
      await zip.close();
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(staging, filePath);
  } catch (error) {
    await rm(staging, { force: true });
    throw error;
  }
  return { status: "saved", fileName: basename(filePath) };
}
