import { Reader, Uint8ArrayReader, ZipReader, ZipWriter } from "@zip.js/zip.js";
import { createHash } from "node:crypto";
import type { FileHandle } from "node:fs/promises";
import type { BackupManifest } from "./backup-snapshot";
import type { FileSaveResult } from "./contracts";
import { InputError } from "./input-error";
import { saveFile, type ChooseDestination } from "./save-file";
import type { Store } from "./store";

// Read the staged ZIP from the same open handle, without buffering the entire archive.
class BackupReader extends Reader<FileHandle> {
  constructor(private file: FileHandle, size: number) {
    super(file);
    this.size = size;
  }

  async readUint8Array(index: number, length: number) {
    const data = new Uint8Array(Math.min(length, this.size - index));
    let offset = 0;
    while (offset < data.length) {
      const { bytesRead } = await this.file.read(data, offset, data.length - offset, index + offset);
      if (!bytesRead) throw new Error("Truncated backup.");
      offset += bytesRead;
    }
    return data;
  }
}

function manifestBytes(manifest: BackupManifest) {
  return Buffer.from(JSON.stringify(manifest, null, 2) + "\n");
}

// Check against the original snapshot, not a manifest read back from the same ZIP.
async function verifyBackup(file: FileHandle, manifest: BackupManifest): Promise<void> {
  const expected = new Map(manifest.members.map(member => [member.path, member]));
  const bytes = manifestBytes(manifest);
  expected.set("manifest.json", {
    path: "manifest.json", byteLength: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex"),
  });
  const reader = new ZipReader(new BackupReader(file, (await file.stat()).size), { useWebWorkers: false });
  try {
    for (const entry of await reader.getEntries()) {
      const member = expected.get(entry.filename);
      if (!member || entry.directory || entry.uncompressedSize !== member.byteLength) throw new Error("Unexpected member.");
      expected.delete(entry.filename);
      const hash = createHash("sha256");
      let length = 0;
      await entry.getData(new WritableStream<Uint8Array>({
        write(chunk) {
          length += chunk.byteLength;
          if (length > member.byteLength) throw new Error("Oversized member.");
          hash.update(chunk);
        },
      }), { checkSignature: true });
      if (length !== member.byteLength || hash.digest("hex") !== member.sha256) throw new Error("Damaged member.");
    }
    if (expected.size) throw new Error("Missing member.");
  } catch {
    throw new InputError("Backup verification failed. No backup was published. Try another destination.");
  } finally {
    await reader.close();
  }
}

export async function saveBackup(db: Pick<Store, "previewBackup" | "streamBackup">, input: unknown,
                                 chooseDestination: ChooseDestination): Promise<FileSaveResult> {
  const { scope, expectedRevision } = (input ?? {}) as { scope?: unknown; expectedRevision?: unknown };
  if (typeof expectedRevision !== "string") throw new InputError("Preview the backup before saving.");
  const preview = db.previewBackup(scope);
  if (expectedRevision !== preview.revision) return { status: "changed" };

  return saveFile("backup", ".zip", chooseDestination, async file => {
    const output = new WritableStream<Uint8Array>({ write: chunk => file.writeFile(chunk) });
    const zip = new ZipWriter(output, { useWebWorkers: false });
    const manifest = await db.streamBackup(preview.scope, expectedRevision, async (path, bytes) => {
      await zip.add(path, new Uint8ArrayReader(bytes), { level: path.startsWith("media/") ? 0 : 6 });
    });
    if (!manifest) return null;
    await zip.add("manifest.json", new Uint8ArrayReader(manifestBytes(manifest)));
    await zip.close();
    return manifest;
  }, verifyBackup);
}
