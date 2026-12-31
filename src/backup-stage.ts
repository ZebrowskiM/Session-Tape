import { ZipReader, type FileEntry } from "@zip.js/zip.js";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import sharp from "sharp";
import { BackupReader } from "./backup-reader";
import { readBackupRecord, type BackupRecord } from "./backup-record";
import type { BackupManifest } from "./backup-snapshot";
import { check, digest, fields, integer, uuid } from "./backup-validation";
import { InputError } from "./input-error";
import { maxImageBytes, maxImagePixels } from "./note-image";

const MiB = 1024 * 1024;
// Bound in-memory staging independently of the ZIP's compression ratio.
const maxMembers = 10_000;
const maxExpanded = 256 * MiB;
const maxJson = 64 * MiB;
const sessionPath = /^sessions\/[1-9][0-9]*\.json$/;
const mediaPath = /^media\/[a-f0-9]{64}\.(png|jpg)$/;

export interface StagedBackup {
  manifest: BackupManifest;
  sessions: BackupRecord[];
  // Original saved bytes keyed by the canonical media member path, shared across sessions.
  media: ReadonlyMap<string, Buffer>;
}

async function inventory(reader: ZipReader<unknown>) {
  const entries = new Map<string, FileEntry>();
  let expanded = 0;
  let json = 0;
  for await (const entry of reader.getEntriesGenerator()) {
    const { filename, uncompressedSize: size } = entry;
    const manifest = filename === "manifest.json";
    const session = sessionPath.test(filename);
    const fileType = (entry.externalFileAttributes >>> 16) & 0o170000;
    check(!entry.directory && !entry.symlink && (!fileType || fileType === 0o100000) &&
      !entry.encrypted && entry.diskNumberStart === 0 && (entry.compressionMethod === 0 || entry.compressionMethod === 8),
      "Expected regular, unencrypted backup files.");
    check((manifest || session || mediaPath.test(filename)) && Buffer.from(filename).equals(entry.rawFilename) &&
      !entries.has(filename), "Invalid or duplicate backup path.");
    const limit = manifest ? 4 * MiB : session ? 32 * MiB : maxImageBytes;
    check(integer(size, 1) && size <= limit, "Backup member exceeds its size limit or is empty.");
    expanded += size;
    if (manifest || session) json += size;
    check(entries.size < maxMembers && expanded <= maxExpanded && json <= maxJson, "Backup exceeds staging limits.");
    entries.set(filename, entry);
  }
  return entries;
}

async function readBytes(entry: FileEntry): Promise<Buffer> {
  // The inventory bounded allocation. Check the actual output too, before copying each chunk.
  const bytes = Buffer.alloc(entry.uncompressedSize);
  let offset = 0;
  await entry.getData(new WritableStream<Uint8Array>({
    write(chunk) {
      check(offset + chunk.byteLength <= bytes.length, "Expanded backup member is too large.");
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    },
  }));
  check(offset === bytes.length, "Incorrect expanded backup member length.");
  return bytes;
}

function parseJson(bytes: Buffer): unknown {
  try {
    // Leave a BOM visible so JSON.parse rejects it, and never replace malformed UTF-8.
    return JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes));
  } catch {
    throw new InputError("Expected valid UTF-8 JSON in the backup.");
  }
}

function validateManifest(value: unknown, entries: Map<string, FileEntry>): asserts value is BackupManifest {
  fields(value, ["format", "formatVersion", "sourceSchemaVersion", "scope", "members"]);
  check(value.format === "session-tape-backup" && value.formatVersion === 1, "Unsupported backup format or version.");
  check(value.sourceSchemaVersion === 11, "Unsupported backup schema version.");
  const { scope, members } = value;
  fields(scope, ["kind"], ["sessionId"]);
  check((scope.kind === "archive" && !("sessionId" in scope)) ||
    (scope.kind === "session" && uuid(scope.sessionId)), "Invalid backup scope.");
  check(Array.isArray(members) && members.length === entries.size - 1, "Missing or unlisted backup members.");

  const paths = new Set<string>();
  const sessions = new Map<string, string>();
  for (const member of members) {
    fields(member, ["path", "byteLength", "sha256"], ["sessionId"]);
    const { path, sessionId, byteLength, sha256 } = member;
    check(typeof path === "string" && path !== "manifest.json" && !paths.has(path) && entries.has(path),
      "Invalid, duplicated or missing manifest path.");
    paths.add(path);
    check(integer(byteLength, 1) && byteLength === entries.get(path)!.uncompressedSize && digest(sha256),
      "Invalid manifest length or digest.");
    if (sessionPath.test(path)) {
      check(uuid(sessionId), "Missing session ID in manifest.");
      sessions.set(path, sessionId);
    } else {
      check(!("sessionId" in member) && path.startsWith(`media/${sha256}.`), "Invalid media path or digest.");
    }
  }
  let previous = "";
  for (let i = 1; i <= sessions.size; i++) {
    const id = sessions.get(`sessions/${i}.json`);
    check(id && id > previous, "Invalid session numbering or duplicate session ID.");
    previous = id;
  }
  check(scope.kind === "archive" || (sessions.size === 1 && previous === scope.sessionId),
    "Session members disagree with the backup scope.");
}

type Attachment = BackupRecord["attachments"][number];

async function validateImage(bytes: Buffer, expected: Attachment): Promise<void> {
  const png = expected.mime === "image/png";
  const signature = png ? "89504e470d0a1a0a" : "ffd8ff";
  check(bytes.subarray(0, signature.length / 2).toString("hex") === signature, "Invalid saved image type.");
  try {
    const decoder = sharp(bytes, { limitInputPixels: maxImagePixels, failOn: "warning" });
    const meta = await decoder.metadata();
    check(meta.format === (png ? "png" : "jpeg") && (meta.pages ?? 1) === 1 &&
      meta.width === expected.width && meta.height === expected.height, "Saved image dimensions do not match.");
    // Decode pixels too. A readable header alone doesn't establish that the image is intact.
    await decoder.resize(1, 1, { fit: "fill", fastShrinkOnLoad: false }).raw().toBuffer();
  } catch (error) {
    if (error instanceof InputError) throw error;
    throw new InputError("Could not decode a saved backup image.");
  }
}

function validateLinks(sessions: BackupRecord[]) {
  const notes = new Set<string>();
  const ids = { events: new Set<string>(), noteVersions: new Set<string>(), attachments: new Set<string>() };
  const images = new Map<string, Attachment>();
  let openSession = false;
  for (const record of sessions) {
    if (record.session.finishedAt === null) {
      check(!openSession, "More than one unfinished session.");
      openSession = true;
    }
    // A late note only exists in the event log. Its note ID must also be unique.
    for (const event of record.events) {
      if (event.kind !== "note.added") continue;
      check(!notes.has(event.payload.noteId), "Duplicate note ID across the backup.");
      notes.add(event.payload.noteId);
    }
    for (const table of ["events", "noteVersions", "attachments"] as const) {
      for (const row of record[table]) {
        check(!ids[table].has(row.id), "Duplicate record ID across the backup.");
        ids[table].add(row.id);
      }
    }
    for (const image of record.attachments) {
      const path = `media/${image.sha256}.${image.mime === "image/png" ? "png" : "jpg"}`;
      const other = images.get(path);
      check(!other || (other.width === image.width && other.height === image.height),
        "Conflicting dimensions for a shared image.");
      images.set(path, image);
    }
  }
  return images;
}

async function readBundle(reader: ZipReader<unknown>): Promise<StagedBackup> {
  const entries = await inventory(reader);
  const root = entries.get("manifest.json");
  check(root, "Missing backup manifest.");
  const manifest = parseJson(await readBytes(root));
  validateManifest(manifest, entries);
  const sessions: BackupRecord[] = [];
  const media = new Map<string, Buffer>();
  for (const member of manifest.members) {
    const bytes = await readBytes(entries.get(member.path)!);
    check(createHash("sha256").update(bytes).digest("hex") === member.sha256, "Backup member failed its SHA-256 check.");
    if (member.sessionId) sessions.push(readBackupRecord(parseJson(bytes), member.sessionId));
    else media.set(member.path, bytes);
  }
  const images = validateLinks(sessions);
  check(images.size === media.size, "Missing or unreferenced backup media.");
  for (const [path, image] of images) {
    const bytes = media.get(path);
    check(bytes, "Missing referenced backup image.");
    await validateImage(bytes, image);
  }
  return { manifest, sessions, media };
}

// Return only the checked snapshot. Never extract entry paths, open a Store or reread the source on import.
export async function stageBackup(path: string): Promise<StagedBackup> {
  try {
    // Do not wait for a writer if a named pipe is selected on Unix.
    await using file = await open(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
    const stat = await file.stat();
    check(stat.isFile() && stat.size <= 272 * MiB, "Expected a backup file no larger than 272 MiB.");
    const reader = new ZipReader(new BackupReader(file, stat.size, 8 * MiB), {
      useWebWorkers: false, strictness: "strict", checkCrc32: true, checkOverlappingEntry: true,
    });
    try {
      return await readBundle(reader);
    } finally {
      await reader.close();
    }
  } catch (error) {
    if (error instanceof InputError) throw error;
    throw new InputError("Could not read a complete, unambiguous backup ZIP. Check the file and try again.");
  }
}
