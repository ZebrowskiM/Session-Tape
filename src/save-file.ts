import { randomUUID } from "node:crypto";
import { open, rename, rm, type FileHandle } from "node:fs/promises";
import { basename, dirname, extname, join } from "node:path";
import type { FileSaveResult } from "./contracts";
import { InputError } from "./input-error";

export type ChooseDestination = () => Promise<{ canceled: boolean; filePath: string }>;

// A null write result means the preview changed while the native picker was open.
export async function saveFile<T>(
  kind: "report" | "backup",
  extension: ".zip" | ".pdf",
  chooseDestination: ChooseDestination,
  write: (file: FileHandle) => Promise<T | null>,
  verify?: (file: FileHandle, written: T) => Promise<void>,
): Promise<FileSaveResult> {
  const { canceled, filePath } = await chooseDestination();
  if (canceled) return { status: "canceled" };
  if (extname(filePath).toLowerCase() !== extension) throw new InputError(`Choose a filename ending in ${extension}.`);

  // Keep the destination intact until a complete, flushed file can replace it in one rename.
  const staging = join(dirname(filePath), `.session-tape-${randomUUID()}.tmp`);
  let staged = false;
  try {
    const file = await open(staging, verify ? "wx+" : "wx", 0o600);
    staged = true;
    try {
      const written = await write(file);
      if (written === null) return { status: "changed" };
      await file.sync();
      await verify?.(file, written);
    } finally {
      await file.close();
    }
    await rename(staging, filePath);
    staged = false;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code;
    if (code === "ENOSPC" || code === "EDQUOT") throw new InputError(`There is not enough space to save the ${kind}. Free up space or choose another drive.`);
    if (code === "EACCES" || code === "EPERM" || code === "EROFS" || code === "EBUSY") {
      throw new InputError("Could not write to that destination. Close the file if it is open or choose a writable folder.");
    }
    throw error;
  } finally {
    if (staged) await rm(staging, { force: true });
  }
  return { status: "saved", fileName: basename(filePath) };
}
