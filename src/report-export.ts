import { randomUUID } from "node:crypto";
import { open, rename, rm, type FileHandle } from "node:fs/promises";
import { basename, dirname, extname, join } from "node:path";
import type { ReportExportResult, SessionReportSnapshot } from "./contracts";
import { InputError } from "./input-error";
import type { Store } from "./store";

export type ChooseReportDestination = () => Promise<{ canceled: boolean; filePath: string }>;

export async function saveReport(
  db: Pick<Store, "reportSnapshot">,
  input: unknown,
  extension: ".zip" | ".pdf",
  chooseDestination: ChooseReportDestination,
  write: (file: FileHandle, snapshot: SessionReportSnapshot, includeImages: boolean) => Promise<void>,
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
  if (extname(filePath).toLowerCase() !== extension) throw new InputError(`Choose a filename ending in ${extension}.`);

  // Keep the destination intact until a complete, flushed file can replace it in one rename.
  const staging = join(dirname(filePath), `.session-tape-${randomUUID()}.tmp`);
  let staged = false;
  try {
    const file = await open(staging, "wx", 0o600);
    staged = true;
    try {
      await write(file, snapshot, includeImages);
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(staging, filePath);
  } catch (error) {
    if (staged) await rm(staging, { force: true });
    const code = (error as NodeJS.ErrnoException | null)?.code;
    if (code === "ENOSPC" || code === "EDQUOT") throw new InputError("There is not enough space to save the report. Free up space or choose another drive.");
    if (code === "EACCES" || code === "EPERM" || code === "EROFS" || code === "EBUSY") {
      throw new InputError("Could not write to that destination. Close the file if it is open or choose a writable folder.");
    }
    throw error;
  }
  return { status: "saved", fileName: basename(filePath) };
}
