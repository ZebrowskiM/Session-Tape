import type { FileHandle } from "node:fs/promises";
import { saveFile, type ChooseDestination } from "./save-file";
import type { ReportExportResult, SessionReportSnapshot } from "./contracts";
import { InputError } from "./input-error";
import type { Store } from "./store";

export type ChooseReportDestination = ChooseDestination;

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
  return saveFile("report", extension, chooseDestination, file => write(file, snapshot, includeImages));
}
