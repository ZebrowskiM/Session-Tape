# Session Tape backup format v1

Session Tape writes this format from **Create backup…** in the archive window. In-app restore is planned. A backup preserves the records needed to reopen a session, including prior wording and unfinished work. The example directory contains the exact files that would go inside a ZIP. You can inspect them with a text editor and verify their hashes with Node. [Example manifest](../examples/backup-v1/manifest.json) · [Backup writer #13](https://github.com/ZebrowskiM/Session-Tape/issues/13) · [Restore #14](https://github.com/ZebrowskiM/Session-Tape/issues/14)

## What a backup contains

Take one SQLite read transaction covering the selected sessions, their dependent records, and the saved image bytes. An edit committed during that read belongs to the next backup. In an archive backup, include every session visible to the transaction, including the one open session if present. An empty archive has an empty member list. A single-session backup includes the selected session, open or finished, and only its referenced media. A missing selected ID is an error.

A v1 ZIP has one root `manifest.json` and exactly the regular file members it lists. JSON uses UTF-8 without a BOM. Member names use the relative paths below. They are independent of user data, titles and local filesystem paths.

| Manifest field | Meaning |
| --- | --- |
| `format`, `formatVersion` | Literal string `session-tape-backup` and integer `1`. These select the wire format. |
| `sourceSchemaVersion` | The source SQLite `PRAGMA user_version` at capture (11 in the example). Database migrations and file-format versions are independent. |
| `scope` | Either `{"kind":"archive"}` or `{"kind":"session","sessionId":"…"}` with exactly one matching session member. |
| `members[]` | Each entry contains `path`, `byteLength` (nonnegative integer), and `sha256` (64 lowercase hexadecimal digits). Session entries also carry their unique `sessionId`. |

Session members are `sessions/1.json`, `sessions/2.json`, and so on, numbered from one in ascending binary session-ID order within this bundle. These numbers are filenames. The session IDs inside the records are persistent. Image members are `media/<sha256>.png` or `media/<sha256>.jpg`. Multiple attachments with identical saved bytes can share one member while keeping separate attachment IDs.

Compute each length and SHA-256 over the exact **uncompressed bytes** stored for that member, including JSON whitespace and line endings. The manifest describes the other members and has no self-hash. ZIP entry order, compression, and filesystem modification time carry no record meaning. A matching digest checks the contents against the manifest. Authenticating the bundle’s origin would require a fingerprint or signature from a source the reader trusts.

## Preview and publication

The preview reads counts and the presence of draft and checkpoint rows without loading image bytes or sending draft text to the window. Original notes count the rows in `notes`. Late notes and corrections are included in the event history. Image counts refer to attachments, so identical images can take up a single media member.

Save checks the scope, selected sessions, latest event sequences and draft revisions before opening the file picker and again inside the read transaction after the picker returns. A change requires a fresh confirmation. A clock heartbeat can advance an existing checkpoint without invalidating the preview. The ZIP contains the checkpoint at capture.

The [writer](../src/backup-zip.ts) streams one member at a time from a separate read-only SQLite connection into a temporary file beside the destination. It flushes the file, reads the ZIP back, checks the exact member list and verifies each uncompressed length and SHA-256 digest against the captured manifest. It checks the manifest bytes against the original serialization too. Only then does it rename the file into place. Canceling the picker writes nothing. A failed write or verification discards the temporary file and leaves a previous backup intact.

For a backup you created yourself, you can also inspect the files in an empty folder and open `manifest.json`. For a single session, match `scope.sessionId` to `sessions/1.json` and confirm only its referenced media appear. Run the command below from the extracted folder to check a session member with Node.

```sh
node -e "const fs=require('node:fs'), crypto=require('node:crypto'), assert=require('node:assert/strict'); const m=JSON.parse(fs.readFileSync('manifest.json')).members.find(x=>x.path==='sessions/1.json'); const b=fs.readFileSync('sessions/1.json'); assert.equal(b.length,m.byteLength); assert.equal(crypto.createHash('sha256').update(b).digest('hex'),m.sha256); console.log('Session length and digest match.')"
```

An empty archive contains only `manifest.json` with an empty `members` array. For that case, skip the session check.

## Check a backup before restore

From a development checkout with dependencies installed, run the checker on the ZIP itself.

```sh
npm run build
node dist/check-backup.js "path/to/backup.zip"
```

A successful check exits with code 0 and reports the number of sessions, unfinished sessions and distinct image files. A failed check exits with code 1 and gives a reason. The checker keeps note text, titles, draft contents and image data out of the output. Keep the original archive even if the check passes. Anyone who can replace a file can also replace its manifest and hashes.

The [reader](../src/backup-stage.ts) opens a single file read-only. It accepts regular, unencrypted ZIP members stored directly or compressed with Deflate. It checks the inventory before expanding members, verifies lengths, CRCs and SHA-256 digests, then checks [session history and references](../src/backup-record.ts) and decodes each distinct image. This release understands backup format 1, source schema 11 and event payload version 1. A successful result holds the validated records and media in memory, so later steps can use that same snapshot after the file is closed. The checker never extracts files or opens SQLite.

These limits bound the amount of data staged in memory. They apply to the checker. The writer can produce larger backups.

| Input | Maximum |
| --- | --- |
| ZIP file | 272 MiB |
| Entries, including the manifest | 10,000 |
| Single ZIP reader request, including the central directory | 8 MiB |
| All expanded members, including the manifest | 256 MiB |
| All expanded JSON combined | 64 MiB |
| Manifest / one session | 4 MiB / 32 MiB |
| Each saved PNG or JPEG | 20 MiB and 32 million pixels |

If a full backup exceeds these limits, keep it and try creating single-session backups from the original archive. A size rejection alone does not indicate corruption. [Planning conflicts](https://github.com/ZebrowskiM/Session-Tape/issues/54) and [restoring records](https://github.com/ZebrowskiM/Session-Tape/issues/55) are planned separately.

## One session member

Each session JSON object has all seven keys below. Empty collections are arrays. A missing draft or checkpoint is the JSON value `null`. The enclosing session supplies the session ID for its child rows. [Finished session](../examples/backup-v1/sessions/1.json) · [Open session](../examples/backup-v1/sessions/2.json) · [Storage schema](../src/store.ts)

| Key | Stored values and relationships |
| --- | --- |
| `session` | `id`, `title`, `startedAt`, nullable `finishedAt`. A null finish time means the session was open at capture. |
| `notes[]` | Each saved note has `id`, current `body`, `createdAt`, nullable `updatedAt`. An image-only note can have an empty body. Sort by note ID in binary order. |
| `noteVersions[]` | Each row has `id`, `noteId`, the **prior** `body` and its `savedAt`. Encode the SQLite integer primary key as a base-10 string to preserve 64-bit precision. Order by numeric ID. The current body stays in `notes`. |
| `events[]` | All session events, ordered by ascending stored `sequence`. Keep `id`, `sessionId`, `sequence`, `sequenceSource`, `occurredAt`, `utcOffsetMinutes`, `elapsedMs`, `phase`, `kind`, `payloadVersion` and the complete `payload` object. |
| `attachments[]` | Each image has `id`, `noteId`, `mime`, `width`, `height` and `sha256`. Sort by attachment ID in binary order. The digest and MIME select its media member. Preserve saved PNG or JPEG bytes and verify the member digest agrees with the stored image digest. |
| `draft` | The persisted `revision` and `body` for this session. Preserve a cleared body with a positive revision. A missing row stays null. |
| `checkpoint` | The captured `phaseSequence`, `observedAt`, `source`, `phaseMs` and `totalMs`. The sequence refers to a phase event in this session. Source is `transition`, `heartbeat`, `quit` or `suspend`. Keep elapsed measurements in milliseconds. |

The events use payload version 1 as defined by the event contract. Preserve UTC timestamp strings, the signed offset in minutes east of UTC, and null values for unknown offsets, phases and elapsed times. Preserve historical payloads with omitted totals, reconstructed sequence markers, interruption details and the Finish summary. A later event can have an earlier wall-clock timestamp. Event IDs are opaque strings and can contain colons. Follow the stored sequence and relationships. [Event and clock contracts](../src/contracts.ts) · [Legacy event reconstruction](../src/session-events.ts)

An ordinary `note.added` event identifies its saved note. Edits retain the note ID and their own event IDs. A correction’s `originalEventId` refers to the original addition in the same session. Older post-Finish edits can identify the original only by `noteId`. Preserve that legacy payload. A late note is stored as a post-Finish event and can have no row in `notes`. An image reference on an original note points to the matching attachment ID and note owner.

Drafts and checkpoints describe the instant captured. Preview their inclusion from the actual rows and surface unfinished sessions for review on restore. The archive has at most one open session. Rebuild the search index and thumbnails from restored records and saved media. The bundle excludes SQLite files, WAL and journal files, FTS rows, window placement, unsaved renderer images and temporary files.

## Trace the example

1. Open `sessions/1.json` from the manifest. In sequence 2 the original caption says “Delivery date cells look blank.” Its `imageId` selects the attachment. Its digest names the three-pixel PNG used as a stand-in for a highlighted snip.
2. Sequence 3 records the decision to keep both orders. Sequence 4 finishes the session. Sequence 5 records the next day’s correction, “Ship-by dates were blank.” Follow its `originalEventId` back to sequence 2. The current caption, prior version and original event are all inspectable. [CSV handoff story](../examples/csv-handoff/report.md)
3. Open `sessions/2.json`. It contains a draft at revision 1 and a heartbeat 15,000 ms into the session. A per-session backup of **CSV import** would set `scope` to `{"kind":"session","sessionId":"10000000-0000-4000-8000-000000000001"}` and keep only `sessions/1.json` and its PNG. A backup of **Next handoff** alone would put its record in `sessions/1.json` and include no image.

From the repository root, verify the finished session member with Node alone. The command reads the file as bytes, prints its length and digest, and exits with an error if either differs from the manifest.

```sh
node -e "const fs=require('node:fs'); const crypto=require('node:crypto'); const dir='examples/backup-v1/'; const path='sessions/1.json'; const m=JSON.parse(fs.readFileSync(dir+'manifest.json')).members.find(x=>x.path===path); const b=fs.readFileSync(dir+path); const hash=crypto.createHash('sha256').update(b).digest('hex'); console.log(b.length,hash); require('node:assert/strict').deepEqual([b.length,hash],[m.byteLength,m.sha256])"
```

Run `node --test test/backup-format.test.cjs` to check the example files and follow the correction and checkpoint links. The full `npm test` suite also rebuilds both sessions through the store, compares every member byte and manifest digest, and captures both scopes while a separate SQLite connection commits new work. The store stages one member at a time and returns the manifest after the entire read succeeds. If staging fails, the bundle writer must discard the staged members. [Serializer](../src/backup-snapshot.ts) · [Snapshot tests](../test/backup-snapshot.test.cjs)
