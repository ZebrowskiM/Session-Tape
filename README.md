# Session Tape

Session Tape is a local-first desktop notebook for documenting the human decisions behind AI-assisted code, research, and document review. Write down what was suggested, what you checked, and what you decided so someone else can follow your reasoning later.

Session Tape is an open-source Electron app written in TypeScript. The archive and quick-note panel share a local SQLite database. Both can save timestamped notes with an image. The mini player shows the current session, and the archive supports search, session filters, pagination, and note version history. Finished sessions can be replayed from the archive. You can correct a finished session’s notes and image captions or add a separately dated late note. Export verification is planned.

## Help build Session Tape

New to the project? Try a small TypeScript change, improve the fictional CSV example, or run a desktop check on a machine you already use. Each contributor task describes where to start, what to deliver and how to tell it worked. A written result on a hardware test is a contribution in its own right.

[Find a first contribution](https://github.com/ZebrowskiM/Session-Tape/issues/84) · [Contributor guide](CONTRIBUTING.md) · [Roadmap](ROADMAP.md)

Working with a coding agent? The repository guide includes a GitHub CLI query for tasks you can verify without a graphical desktop. [Agent guide](AGENTS.md)

## Run locally

Use Node.js **24.13 or newer in the 24.x series** with npm 11. The included `.nvmrc` pins the version used to verify the starter. Clone the repository or extract the source ZIP. Open a terminal in the Session-Tape folder containing `package.json` and `package-lock.json`.

```sh
npm ci
npm start
```

The first setup and Electron runtime download need internet access. After installation, the running app reads and writes local files. On Linux, run the desktop app from a graphical session.

## Try the first workflow

1. In the archive, start a session named **CSV import**.
2. Select **Open panel**, type “Only the delivery dates were blank,” and press **Ctrl+Enter** or **Cmd+Enter**. Wait for **Note saved**.
3. Return to the archive and search for **delivery**. The note shows its session and local display time. Use **Edit** to update it; its earlier text and save time remain in version history.
4. Close both windows and relaunch. The active session and saved note are restored. **Finish session** closes it to new entries and keeps its notes searchable.

Use **Pause** or **Resume focus** in either window. During focus, choose 5, 10, 15 or a custom number of whole minutes and select **Start break**. Both windows show the countdown. **End early** returns to focus immediately. If the app stays open, expiry returns to focus at the scheduled boundary. **Finish session** in the archive closes an active break and ends the session.

Both windows show live **Focus**, **Break**, **Paused**, and **Total elapsed** clocks. Total elapsed advances across all phases. During a break, **Break** counts time spent on breaks so far, while the countdown shows time left on the current break.

Notes and edits carry the phase in which you saved them. Each phase change checkpoints measured focus, break and pause time. A break end records its reason, its effective time and the time the app processed it. After an orderly quit, reopening before the deadline restores the remaining countdown. Reopening after that deadline records the overdue break and leaves the session paused until you resume. Time while the app was closed is excluded from the measured totals.

While a session is open, the app saves one clock checkpoint every 15 seconds, when you save a note or change phase, when the OS signals sleep, and when you quit normally. These updates share a single database row and do not add entries to the timeline. Finishing the session saves its final totals and removes the checkpoint.

After reopening, the focus, break, and pause clocks show measured minimums. They retain the last saved measurement for the active phase. A later timestamped note can raise the total elapsed minimum. After an unexpected exit, the session reopens paused. The log records the interval from the last saved observation to reopening as unverified. Older archives without a trustworthy observation show an unknown duration. A dash means the archive has no measurement for that phase.

When the OS signals sleep, Session Tape freezes the clocks. On wake, or on the first launch after that sleep if the app exited, the session returns **paused**. Select **Resume** to start counting focus again. **Unverified** shows the gap between the two UTC observations. Total elapsed includes known gaps. If the clock went backwards, the gap is shown as **Unknown** and its duration is left out of the total. A forward clock adjustment during sleep can affect the displayed estimate. If a break deadline fell within the gap, the event log records its scheduled time and the later time it was processed.

If the app is running and goes 30 seconds (two heartbeat periods) without a clock observation, it pauses at the next check. The archive records the entire gap as unverified. A delayed timer, note save, or break deadline can trigger this check. For these live gaps, the app estimates duration from UTC when the system and monotonic clocks agree within one heartbeat. Clock disagreement or rollback leaves the duration unknown. Resume focus when you return.

### Save a screenshot with a note

On Windows, press **Win + Shift + S**, mark up the capture in Snipping Tool, and copy the finished image. Paste into the note field with **Ctrl+V**. On macOS, **Control + Shift + Command + 4** copies a selection for **Cmd+V**. On Linux, copy a selection using the desktop screenshot tool. You can also use **Attach image** to choose a saved PNG or JPEG.

Each note can hold one image up to 20 MiB and 32 megapixels. Check the preview, add an optional caption, then select **Save note**. The note gets its timestamp when you save. Select the thumbnail in the archive to inspect the full-size image. Unsaved text and images stay in their editing window until you save or close it.

### Find notes and pop out the session

Choose **Sessions** in the archive to search titles, including sessions with no notes. Choose **Notes** to search note text, earlier wording, image captions, corrections and late notes. A title match also finds entries in that session. Words can appear in any order. Fragments and punctuation are searchable, including `ORD-1042`, `C++` and quoted text. Clear the search box to browse.

Combine **Session**, **Entry type**, **From** and **Through** to narrow results. Both dates are inclusive. **Time zone** defaults to the offset captured with each event, with UTC for unknown offsets. You can also choose UTC or the computer’s local zone. Each revision uses its own recorded time. A Tuesday correction to a Monday note appears under Tuesday.

The archive starts with 10 results per page. **Items per page** also offers 20, 50 and 100. Results are ordered by the newest matching event time, with a stable ID to break ties. A new committed event restarts an older paging cursor at the first page. Historical matches on one note share a card. Choose **Open a recorded version** to jump to an exact event, or open a correction or late note directly. **Back to search results** returns keyboard focus to the result. **Version history** lets you inspect earlier wording and restore a version as a new edit.

Choose a finished recording in the **Session** filter to open its timeline below the notes. Select a marker to see the entry and phase at that exact event. The last note or image stays visible across pauses and breaks. With a marker focused, use Left or Right to step through events, including ones with the same timestamp. Home and End jump to the first and last markers.

Drag the elapsed-time slider to seek and pause. A seek includes all events at that offset, in saved sequence order. **Play** runs at 1×, 5×, or 20×. You can change speed during replay. **Restart** returns to the first marker and keeps the current play or pause state. Playback stops at Finish. Choose **Correct note** or **Correct caption** on an archived entry to save a revision with an optional reason. To record something you learned later, select the finished session and choose **Add late note**. Both appear under **Changes after finish**. Each correction links to its original entry. A late note has its own timestamp and no position on the original playback.

Set **Show** to **Changes after finish** to browse corrections and late notes together. Search their text or reason, then choose **Open correction** or **Open late note** to jump to that change in the timeline.

Choose **Export session report…** in a finished session’s timeline to review the event, note, and amendment counts. **Preview report.md** shows the Markdown text. Captions are always included. Select **Include images** to include the pictures too. Choose **Save PDF…** for a paginated document with clickable correction links, or **Save ZIP…** for Markdown and its image files. Both formats can be read offline.

An ≈ marker means the archive lacks a recorded elapsed offset. Replay estimates its position from saved timestamps, bounded by neighboring recorded offsets and event order. These estimates are for navigation only. Session clock totals are stored separately.

Choose **Mini player** to keep the session clocks and pause/resume control in a separate window while the archive is minimized. **Expand panel** brings back the note editor and its draft. The panel requests always-on-top on Windows, macOS, and Linux X11. On Wayland it remains a separate movable window.

The archive and panel share one text draft per active session. Text saves after you pause typing for half a second, and leaving the editor flushes pending changes. Closing a window or quitting the app also saves pending text. If a draft conflicts or the write fails, the editor stays open so you can recover it. **Draft text saved** means you can reopen the app and continue typing. Images stay in the window where you attached them until you save the note. If both editors change the same draft, copy any local text you want to keep before choosing **Load saved text**.

Choose **Finish session** in either editor. If there is a draft, review the text and choose **Save and finish**, **Discard and finish**, or **Keep working**. Saving records the note and ends the session in one transaction. For a draft with an image, finish in the window where you attached it. If the other window changes the text while you are choosing, reopen Finish to review the updated draft.

Choose **Hide** in the panel or mini player to put it away. The session keeps running and the window retains unsaved text and images. Choose **Show panel** from the Session Tape system tray or macOS menu bar icon to return to the same window and mode. You can also use **Open panel** in the archive to return directly to the editor. On desktops without a visible tray icon, launching Session Tape again brings the archive forward.

The editor and mini player each remember their own size between launches. On Windows, macOS, and X11, both reopen at the last panel position. If you disconnect a monitor or change its scaling, the panel fits the available desktop, including the next time you open it. Expanding the mini player near a screen edge keeps the editor on the same display. On Wayland, the compositor controls window placement.

An exclusive fullscreen app can cover the panel. On macOS the panel normally stays in its Space, and a fullscreen app may occupy a different Space. Switch back to the panel’s Space to reach it. On Windows, lock screens and UAC prompts that use the secure desktop temporarily replace the desktop containing the panel. Return to your desktop to continue typing. On Wayland, you can drag the panel by its title bar or use the note editor and session controls in the archive.

### Back up your work

1. In the archive window, choose **Create backup…** beside **Archive location**.
2. Choose **Entire archive** or one open or finished session. Check the session, note and image counts. The preview identifies the open session and shows whether a saved text draft and clock checkpoint will be included.
3. Choose **Save backup…** and pick a private location for the ZIP. If a note or draft changes before capture, review the updated preview and save again. Wait for **Saved and verified** before moving the file.

**The ZIP is unencrypted.** A backup includes earlier wording, amendments and all saved images in scope. Search filters do not hide records from a backup. Wait for **Draft text saved** to include your latest draft and save any pending images as notes first. A cleared draft retains its revision with an empty body.

The app checks the saved bytes against the [version 1 manifest](docs/backup-format-v1.md) before replacing any existing file. In-app restore is [planned](https://github.com/ZebrowskiM/Session-Tape/issues/14). Keep your original archive. For a handoff, use **Export session report…** so you can review the report and choose whether to share images.

To check an existing backup offline from a development checkout, run `npm run build` and then `node dist/check-backup.js "path/to/backup.zip"`. The [read-only checker](docs/backup-format-v1.md#check-a-backup-before-restore) reports session and image counts without opening your archive or extracting the ZIP.

## Example: fictional CSV handoff

A readable sample of the longer handoff story — original snip caption, decision to keep both orders, and a separately dated correction — lives in [`examples/csv-handoff/report.md`](examples/csv-handoff/report.md). Open that report alone and identify the decision and the correction (including which earlier event the correction references). All data there is invented. The snip graphic is a **design preview**, not a screenshot of a shipping feature.

## Develop and package

| Command | Result |
| --- | --- |
| `npm run build` | Type-check and compile the TypeScript into `dist/`. |
| `npm test` | Build and run the SQLite persistence, validation and retry tests in temporary profiles. |
| `npm run test:panel` | Open Electron and check autosave, quit and relaunch, Finish choices, two-window conflicts, and shortcut save through a one-minute break. Requires a graphical desktop. |
| `npm run package` | Produce a runnable application directory for the current platform under `out/`. |
| `npm run make` | Produce a host-platform application ZIP under `out/make/`. |

The main process owns both windows and the database. It uses `node:sqlite` supplied by the pinned Electron runtime, so the starter has no separate native SQLite dependency to rebuild. Each note has a client-generated ID to make a retry safe if a save acknowledgement is lost. The renderer uses a typed preload bridge, bundled resources, context isolation and sandboxed windows.

| Path | Responsibility |
| --- | --- |
| `src/main.ts` | Desktop lifecycle, window creation, sender checks and IPC handlers |
| `src/contracts.ts`, `src/preload.ts` | Shared types and the window API |
| `src/store.ts` | Versioned SQLite schema, sessions, notes and search |
| `src/renderer.ts`, `ui/` | Archive, compact panel, keyboard entry and status feedback |
| `test/store.test.cjs` | File-backed database regression tests |
| `forge.config.cjs` | Host-platform application packaging and ZIP artifacts |

User data lives in `session-tape.sqlite` inside Electron’s per-user application-data folder for **Session Tape**. The app stores timestamps in UTC. Search results can display the recorded offset, local time or UTC. Local storage relies on the device for at-rest protection.

Archive format 11 builds an FTS5 search index from committed session events. Each new index entry is written in the same SQLite transaction as the event. Open **Search index → Rebuild search index** below the results to regenerate it from the archive. The app also regenerates a missing index table on startup.

Archive format 10 adds one shared text draft per active session. Both windows can call `readDraft(sessionId)` and pass its revision to `saveDraft({ sessionId, expectedRevision, body })`. Passing `draftRevision` to `addNote` clears that revision in the same transaction that saves the note. Drafts stay out of search and the session event log.

Read a session’s history with `sessionEvents({ sessionId, afterSequence })`. A successful reply’s value contains up to 100 `events` and a `nextSequence` cursor. Pass that cursor as `afterSequence` to continue. A null cursor means the read reached the end. Reconstructed history preserves each note’s revision order and original timestamps. Older archives cannot always establish which side of session finish an edit occurred on.

Recorded events use the process monotonic clock for `elapsedMs`. Whether that clock advances during system sleep depends on the OS. Use the per-session sequence for replay. An unknown elapsed time is stored as null.

For a `break.ended` event, `elapsedMs` locates the effective boundary on the session clock when known. The payload links back to the break’s start sequence. `effectiveAt` is the scheduled deadline for expiry or the time of a manual end. `processedAt` and `occurredAt` give the time the app handled the transition.

### Recover an archive after an upgrade failure

Before changing an existing archive, Session Tape saves a verified copy beside the live database. The filename includes the source schema version, from `session-tape.sqlite.before-v1-upgrade.sqlite` through `session-tape.sqlite.before-v10-upgrade.sqlite`. The copy includes committed changes in SQLite’s write-ahead log. The app holds the SQLite write lock during copying, verification, and migration so another writer cannot change the archive between those steps. Large archives can take longer to open.

After a successful upgrade the app shows the recovery file’s path. The file contains your unencrypted notes and edit history. Keep it until you have checked the upgraded archive, then delete it if you no longer need it. Each upgrade retry replaces the copy for that source version only after verifying the new copy.

If the copy cannot be saved and verified, the app stops before upgrading. Check free space and write access in the data folder shown in the error, then retry. You can use the version that last opened your archive successfully in the meantime. If the upgrade failed after the copy was verified, the error gives its path. Use these steps to restore that copy.

1. Quit Session Tape. Move `session-tape.sqlite` and any adjacent `session-tape.sqlite-wal`, `session-tape.sqlite-shm` or `session-tape.sqlite-journal` files together into a separate folder for safekeeping.
2. Copy the verified pre-upgrade file to the original folder and name the **copy** `session-tape.sqlite`.
3. Open the restored copy with the app version that last read it successfully. To retry with the newer build, first address the reported error.

## Next milestones

The goal is a reviewable record of human judgment, not an AI detector. Start with one end-to-end workflow: record a suggestion, the evidence you checked, and your decision; revisit it later; add a correction without rewriting the original; and share a report someone can read without the app.

1. **Capture the decision as you work.** Build on the existing notes with an [ordered session log](https://github.com/ZebrowskiM/Session-Tape/issues/1) and [draft recovery](https://github.com/ZebrowskiM/Session-Tape/issues/5). Start with optional prompts for what AI suggested, what you checked, and what you accepted, changed, or rejected and why. Keep capture manual; a draft is not a recorded decision. Mark uncertain time after [sleep or clock changes](https://github.com/ZebrowskiM/Session-Tape/issues/3) rather than inventing activity.
2. **Revisit and correct without erasing the record.** Start with a chronological view of saved notes and [linked corrections](https://github.com/ZebrowskiM/Session-Tape/issues/10). Preserve the original across restarts and give each correction its own date. Test the text workflow against the fictional CSV example and extend it to [manual snips](https://github.com/ZebrowskiM/Session-Tape/issues/6) and [note history](https://github.com/ZebrowskiM/Session-Tape/issues/8). Use the keyboard-accessible timeline to inspect the original session. The archive can now find individual recorded versions and amendments by date, session and type.
3. **Share only what the reader needs.** Start with an offline [Markdown report](https://github.com/ZebrowskiM/Session-Tape/issues/11), then [PDF](https://github.com/ZebrowskiM/Session-Tape/issues/12) from the same report model. Preview the contents, allow sensitive notes or attachments to be omitted, and label partial exports. Keep unsaved drafts and local file paths out; verify that correction links still work after moving the bundle. Use the [next-day handoff pilot](https://github.com/ZebrowskiM/Session-Tape/issues/25) to check that someone with only the report can explain the decision, its rationale, and the later correction.
4. **Detect changes after export.** Under [local data controls and provenance](https://github.com/ZebrowskiM/Session-Tape/issues/15), hash the final report ZIP (report and included attachments) with SHA-256 and save the digest separately. An offline check should report **matches**, **changed**, or **no trusted reference**. Test the untouched ZIP and copies with an edited report, replaced attachment, or missing attachment. If the user exports a correction, produce a new bundle and digest rather than overwriting the old export as if nothing changed.
   - **Optional signing:** Later, add a detached digital signature over the finished bundle. Keep the private key out of the export and verify offline against a public key the recipient trusts independently of the bundle. A key shipped alongside the export is not by itself a trust source. Label untrusted keys separately from invalid signatures.
   - **What this does not prove:** Files remain editable, and a matching digest or valid signature does not prove who wrote a note, that the review happened, that the report is complete, or whether AI was used. An optional [trusted timestamp](https://www.rfc-editor.org/rfc/rfc3161.html) could establish that the bundle existed by a certain time, not when individual entries were made.

[Restoring a backup](https://github.com/ZebrowskiM/Session-Tape/issues/14) and cross-platform packaging remain on the roadmap.

## License

Session Tape is available under the [MIT License](LICENSE). Copyright (c) 2026 Marek Zebrowski. See [contributing](CONTRIBUTING.md) for the local workflow.
