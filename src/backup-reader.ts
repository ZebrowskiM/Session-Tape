import { Reader } from "@zip.js/zip.js";
import type { FileHandle } from "node:fs/promises";

// Keep ZIP reads on the same handle. Staging also limits metadata reads before zip.js allocates its directory.
export class BackupReader extends Reader<FileHandle> {
  constructor(private file: FileHandle, size: number, private maxRead = Infinity) {
    super(file);
    this.size = size;
  }

  async readUint8Array(index: number, length: number) {
    if (!Number.isSafeInteger(index) || index < 0 || !Number.isSafeInteger(length) || length < 0 ||
        length > this.maxRead) throw new Error("Invalid backup read.");
    const data = new Uint8Array(Math.max(0, Math.min(length, this.size - index)));
    let offset = 0;
    while (offset < data.length) {
      const { bytesRead } = await this.file.read(data, offset, data.length - offset, index + offset);
      if (!bytesRead) throw new Error("Truncated backup.");
      offset += bytesRead;
    }
    return data;
  }
}
