import type { ArchiveHit, ArchiveSearchQuery, SearchCursor, SearchEvent } from "./contracts";
import { amendmentTime, element } from "./dom.mjs";
import { bindBackupPreview } from "./backup-preview.mjs";
import { bindReportPreview } from "./report-preview.mjs";
import { sessionTimeline } from "./timeline-view.mjs";

const api = window.sessionTape;
const panel = new URLSearchParams(location.search).get("view") === "panel";
const startForm = element<HTMLFormElement>("start-form");
const noteForm = element<HTMLFormElement>("note-form");
const titleField = element<HTMLInputElement>("title");
const bodyField = element<HTMLTextAreaElement>("note");
const searchField = element<HTMLInputElement>("search");
const sessionFilter = element<HTMLSelectElement>("session-filter");
const archiveView = element<HTMLSelectElement>("archive-view");
const dateFrom = element<HTMLInputElement>("date-from");
const dateTo = element<HTMLInputElement>("date-to");
const zone = element<HTMLSelectElement>("date-zone");
const entryType = element<HTMLSelectElement>("entry-type");
const localZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
element("local-zone").textContent = "Local (" + localZone + ")";
const backToResults = element<HTMLButtonElement>("return-results");
const detail = element<HTMLDialogElement>("search-detail");
let inspectedSession: string | null = null;
let resultButtonId: string | null = null;
let nextCursor: SearchCursor | null = null;
let cursors: (SearchCursor | null)[] = [null];
const addLate = element<HTMLButtonElement>("add-late");
const sizeField = element<HTMLSelectElement>("page-size");
const prevPage = element<HTMLButtonElement>("prev-page");
const nextPage = element<HTMLButtonElement>("next-page");
let pageNumber = 1;
const saveButton = element<HTMLButtonElement>("save-note");
const imagePicker = element<HTMLInputElement>("image-file");
const chooseImage = element<HTMLButtonElement>("choose-image");
const removeImage = element<HTMLButtonElement>("remove-image");
const preview = element<HTMLImageElement>("image-preview");
const viewer = element<HTMLDialogElement>("image-viewer");
const fullImage = element<HTMLImageElement>("full-image");
const timeline = panel ? null : sessionTimeline(id => {
  fullImage.src = "note-image://saved/" + id + "/full";
  viewer.showModal();
});
const phaseButton = element<HTMLButtonElement>("change-phase");
const breakForm = element<HTMLFormElement>("break-form");
const breakLength = element<HTMLSelectElement>("break-length");
const customMinutes = element<HTMLInputElement>("break-minutes");
const countdown = element("countdown");
const focusTime = element("focus-time");
const breakTime = element("break-time");
const pausedTime = element("paused-time");
const totalTime = element("total-time");
const unverifiedClock = element("unverified-clock");
const unverifiedTime = element("unverified-time");
const unknownGaps = element("unknown-gaps");
const clockNote = element("clock-note");
const finishDialog = element<HTMLDialogElement>("finish-dialog");
const finishButton = element<HTMLButtonElement>("finish");
const clearDraft = element<HTMLButtonElement>("clear-draft");
const notice = element("status");
let active: import("./contracts").Session | null = null;
if (!panel) bindBackupPreview(sessionFilter, () => inspectedSession ?? sessionFilter.value);
if (!panel) bindReportPreview(() => inspectedSession ?? (sessionFilter.value !== active?.id ? sessionFilter.value : null));
type NoteDraft = import("./contracts").NoteDraft;
const draftStatus = element("draft-status");
const draftAction = element<HTMLButtonElement>("draft-action");
// The text in this window is based on baseDraft. Keep newer revisions separate until they can be adopted.
let baseDraft: NoteDraft | null = null;
let latestDraft: NoteDraft | null = null;
let draftWrite: Promise<void> | null = null;
let draftTimer: number | undefined;
let draftError = "";
let pendingNoteId: string | null = null;
let imageId: string | undefined;
let importing = false;
let reading = 0;
let saving = false;
let finishing = false;
let submission: Promise<void> | undefined;
let notesPending = true;
let clockInterval: number | undefined;
let mini = false;
function setMini(value: boolean): void {
  mini = value;
  document.body.classList.toggle("mini", value);
  element("mini-mode").textContent = value ? "Expand panel" : "Mini player";
}
const unsubscribeMini = api.onMiniChange(setMini);
if (panel) void api.isMini().then(result => { if (result.ok) setMini(result.value); });
element("mini-mode").addEventListener("click", () => { void apply(api.show(mini ? "panel" : "mini")); });

type ArchiveNote = import("./contracts").Note;
const editDialog = element<HTMLDialogElement>("edit-dialog");
const editForm = element<HTMLFormElement>("edit-form");
const editField = element<HTMLTextAreaElement>("edit-body");
const editSubmit = element<HTMLButtonElement>("submit-edit");
let editBase: ArchiveNote | null = null;
let competingVersion: ArchiveNote | null = null;
let editTrigger: HTMLElement | null = null;
let editSaving = false;
let lateNote: { id: string; sessionId: string } | null = null;
const editReason = element<HTMLTextAreaElement>("edit-reason");
let lastRenderedQuery = "";

document.body.classList.toggle("panel", panel);
element("heading").textContent = panel ? "Quick note" : "Session archive";
element("switch").textContent = panel ? "Open archive" : "Open panel";
const hidePanel = element<HTMLButtonElement>("hide-panel");
hidePanel.hidden = !panel;
hidePanel.addEventListener("click", () => { void apply(api.hidePanel()); });
element("archive").hidden = panel;
element("shortcut").textContent = /mac/i.test(navigator.platform) ? "⌘ + Enter" : "Ctrl + Enter";
element("snip-hint").textContent = /Win/i.test(navigator.platform) ? "Win + Shift + S to snip. Copy your marked-up image and paste it here."
  : /Mac/i.test(navigator.platform) ? "Control + Shift + Command + 4 to copy a selection. Paste it here."
  : "Use your desktop screenshot tool, then paste here or choose a PNG or JPEG.";

function showStatus(message: string, error = false): void {
  notice.textContent = message;
  notice.classList.toggle("error", error);
}

function orphanedDraft(): boolean {
  return Boolean(baseDraft && baseDraft.sessionId !== active?.id &&
    ((bodyField.value && bodyField.value !== baseDraft.body) || imageId || importing));
}

function draftConflict(): boolean {
  return Boolean(baseDraft && latestDraft?.sessionId === baseDraft.sessionId && latestDraft.revision > baseDraft.revision);
}

function controls(): void {
  const orphan = orphanedDraft();
  const conflict = draftConflict();
  noteForm.hidden = !active && !orphan;
  const busy = saving || finishing || importing || !active || orphan;
  finishButton.disabled = busy || conflict;
  bodyField.readOnly = saving || finishing;
  saveButton.disabled = busy || (conflict && !pendingNoteId);
  chooseImage.disabled = busy;
  removeImage.disabled = saving || finishing || importing;
  clearDraft.disabled = saving || finishing || importing || Boolean(draftWrite);
  bodyField.required = !imageId;
  clearDraft.hidden = !orphan;
  if (orphan) showStatus("The original session is closed. Copy any text you need, then clear this draft.", true);

  let message = "";
  if (baseDraft && !orphan) {
    if (conflict) message = "Draft changed in the other window. Copy any text you want to keep before loading the saved text.";
    else if (draftError) message = draftError;
    else if (draftWrite || bodyField.value !== baseDraft.body) message = "Text save pending…";
    else if (baseDraft.body) message = "Draft text saved.";
  }
  if (draftStatus.textContent !== message) draftStatus.textContent = message;
  draftAction.hidden = orphan || (!conflict && !draftError);
  draftAction.disabled = saving || finishing || Boolean(draftWrite);
  draftAction.textContent = conflict ? "Load saved text" : "Retry save";
}

function useLatestDraft(): void {
  baseDraft = latestDraft;
  const text = baseDraft?.body ?? "";
  // Assigning even an identical value can move the caret in a focused editor.
  if (bodyField.value !== text) bodyField.value = text;
  pendingNoteId = null;
  draftError = "";
}

function reconcileDraft(): void {
  const canAdopt = baseDraft?.sessionId !== latestDraft?.sessionId ||
    (draftConflict() && (bodyField.value === baseDraft?.body || bodyField.value === latestDraft?.body));
  if (canAdopt && !saving && !draftWrite && !orphanedDraft()) useLatestDraft();
  controls();
}

function observeDraft(draft: NoteDraft | null): void {
  if (!draft || latestDraft?.sessionId !== draft.sessionId || draft.revision > latestDraft.revision) latestDraft = draft;
  reconcileDraft();
}

async function flushDraft(): Promise<boolean> {
  window.clearTimeout(draftTimer);
  while (draftWrite) await draftWrite;
  if (!baseDraft || saving) return true;
  if (orphanedDraft() || draftConflict()) return false;
  const { sessionId, revision, body } = baseDraft;
  const text = bodyField.value;
  if (text === body) return true;
  draftError = "";
  draftWrite = api.saveDraft({ sessionId, expectedRevision: revision, body: text }).then(result => {
    if (result.ok) {
      baseDraft = result.value;
      if (sessionId === active?.id) observeDraft(result.value);
    } else {
      draftError = result.error;
    }
  }).catch(() => {
    draftError = "Could not confirm the draft save. Your text is still here.";
  }).finally(() => {
    draftWrite = null;
    reconcileDraft();
  });
  await draftWrite;
  return !draftError && !draftConflict() && !orphanedDraft();
}

draftAction.addEventListener("click", () => {
  if (draftConflict()) {
    useLatestDraft();
    controls();
    bodyField.focus();
  } else {
    void flushDraft();
  }
});

async function attachFile(file: File): Promise<void> {
  if (chooseImage.disabled || !active) return;
  if (file.size > 20 * 1024 * 1024) { showStatus("Choose a PNG or JPEG up to 20 MiB.", true); return; }
  const sessionId = active.id;
  importing = true;
  controls();
  try {
    const result = await api.prepareImage(sessionId, new Uint8Array(await file.arrayBuffer()));
    if (!result.ok) { showStatus(result.error, true); return; }
    imageId = result.value.id;
    pendingNoteId = null;
    preview.src = result.value.preview;
    element("image-draft").hidden = false;
    showStatus("Image attached. Add an optional caption, then save.");
  } catch {
    showStatus("Could not load the image. Try choosing the file again.", true);
  } finally {
    importing = false;
    controls();
  }
}

function clearImage(): void {
  if (imageId) void api.discardImage(imageId).catch(() => {});
  imageId = undefined;
  pendingNoteId = null;
  preview.removeAttribute("src");
  element("image-draft").hidden = true;
}

chooseImage.addEventListener("click", () => imagePicker.click());
imagePicker.addEventListener("change", () => {
  const file = imagePicker.files?.[0];
  imagePicker.value = "";
  if (file) void attachFile(file);
});
noteForm.addEventListener("paste", event => {
  const file = Array.from(event.clipboardData?.files ?? []).find(item => item.type.startsWith("image/"));
  if (!file) return;
  event.preventDefault();
  void attachFile(file);
});
removeImage.addEventListener("click", () => {
  clearImage();
  showStatus("");
  controls();
});
viewer.addEventListener("close", () => fullImage.removeAttribute("src"));

function setDuration(node: HTMLElement, ms: number | null, roundUp = false): void {
  let value = "—";
  if (ms !== null) {
    const seconds = roundUp ? Math.ceil(ms / 1000) : Math.floor(ms / 1000);
    const minutes = Math.floor(seconds / 60);
    const pad = (n: number) => String(n).padStart(2, "0");
    value = minutes >= 60 ? `${Math.floor(minutes / 60)}:${pad(minutes % 60)}:${pad(seconds % 60)}`
      : `${minutes}:${pad(seconds % 60)}`;
  }
  if (node.textContent !== value) node.textContent = value;
}

function showClocks({ active: session, clock, breakRemainingMs: remaining }: import("./contracts").Snapshot): void {
  window.clearInterval(clockInterval);
  countdown.hidden = remaining === null;
  clockNote.hidden = !clock?.partial;
  const gaps = clock?.unverified;
  clockNote.textContent = gaps
    ? "Total elapsed includes the known unverified intervals estimated from the system clock."
    : "Times are measured minimums. Earlier intervals may be missing.";
  unverifiedClock.hidden = !gaps;
  if (gaps) {
    const hasKnownTime = gaps.knownMs > 0 || gaps.unknownIntervals === 0;
    if (hasKnownTime) setDuration(unverifiedTime, gaps.knownMs);
    else unverifiedTime.textContent = "";
    unknownGaps.textContent = gaps.unknownIntervals ? (hasKnownTime ? " + unknown" : "Unknown") : "";
  }
  if (!session) return;
  const sampledAt = performance.now();
  const tick = () => {
    const delta = clock?.frozen ? 0 : performance.now() - sampledAt;
    const phase = session.phase;
    setDuration(focusTime, clock && phase ? clock.focusMs + (phase === "focus" ? delta : 0) : null);
    setDuration(pausedTime, clock && phase ? clock.pausedMs + (phase === "paused" ? delta : 0) : null);
    setDuration(breakTime, clock && phase ? clock.breakMs + (phase === "break" ? Math.min(delta, remaining ?? 0) : 0) : null);
    setDuration(totalTime, clock ? clock.totalMs + delta : null);
    if (remaining !== null) setDuration(countdown, Math.max(0, remaining - delta), true);
  };
  tick();
  if (clock || remaining !== null) clockInterval = window.setInterval(tick, 250);
}

function updateEditControls(): void {
  const correction = !!editBase && editBase.sessionId !== active?.id;
  element("edit-reason-field").hidden = !lateNote && !correction;
  editReason.readOnly = editField.readOnly = editSaving;
  editSubmit.textContent = lateNote ? "Save late note" : correction ? "Save correction" : "Save edit";
  element<HTMLButtonElement>("cancel-edit").disabled = editSaving;
  element<HTMLButtonElement>("review-edit").disabled = editSaving;
  editField.required = !editBase?.imageId;
  editSubmit.disabled = editSaving || competingVersion !== null || (editField.required && !editField.value.trim());
}

function openEditor(note: ArchiveNote, trigger: HTMLElement, versionIndex = 0): void {
  const version = note.versions[versionIndex];
  editBase = note;
  competingVersion = null;
  editReason.value = "";
  editTrigger = trigger;
  element("edit-conflict").hidden = true;
  element("edit-error").textContent = "";
  element("edit-heading").textContent = versionIndex ? "Restore an earlier version" : note.sessionId === active?.id ? "Edit note" : note.imageId ? "Correct caption" : "Correct note";
  element("edit-context").textContent = `${note.sessionTitle} · Version from ${new Date(version.savedAt).toLocaleString()}`;
  editField.value = version.body;
  updateEditControls();
  editDialog.showModal();
  editField.focus();
  editField.setSelectionRange(editField.value.length, editField.value.length);
}

function checkEditBase(notes: ArchiveNote[]): void {
  if (!editBase) return;
  const latest = notes.find(note => note.id === editBase?.id);
  if (latest) showCompetingVersion(latest);
}

function showCompetingVersion(latest: ArchiveNote): void {
  if (!editBase || latest.id !== editBase.id || latest.updatedAt === editBase.updatedAt) return;
  competingVersion = latest;
  element("latest-text").textContent = latest.body;
  element("edit-conflict").hidden = false;
  updateEditControls();
}

async function fetchLatestNote(id: string): Promise<void> {
  try {
    const result = await api.note(id);
    if (!result.ok) {
      element("edit-error").textContent += ` Could not load the latest version: ${result.error}`;
      return;
    }
    if (editBase?.id === id) showCompetingVersion(result.value);
  } catch {
    element("edit-error").textContent += " Could not load the latest version. Try again.";
  }
}

function closeEditor(): void {
  const id = editBase?.id;
  lateNote = null;
  const trigger = editTrigger;
  editDialog.close();
  editBase = null;
  competingVersion = null;
  editTrigger = null;
  if (trigger?.isConnected) trigger.focus();
  if (document.activeElement !== trigger) (document.getElementById("edit-" + id) ?? searchField).focus();
}

function displayTime(value: string): HTMLTimeElement {
  const time = document.createElement("time");
  time.dateTime = value;
  time.textContent = new Date(value).toLocaleString();
  return time;
}

function noteCard(note: ArchiveNote, historyOpen?: boolean): HTMLLIElement {
  const row = document.createElement("li");
  const meta = document.createElement("div");
  meta.className = "note-meta";
  meta.append(note.sessionTitle + " · ", displayTime(note.createdAt));
  if (note.updatedAt !== note.createdAt) meta.append(" · Updated ", displayTime(note.updatedAt));
  const body = document.createElement("p");
  body.className = "note-text";
  body.textContent = note.body;
  const edit = document.createElement("button");
  edit.id = "edit-" + note.id;
  edit.type = "button";
  edit.className = "quiet";
  edit.textContent = note.sessionId === active?.id ? "Edit" : note.imageId ? "Correct caption" : "Correct note";
  edit.addEventListener("click", () => openEditor(note, edit));
  row.append(meta);
  if (note.imageId) {
    const url = "note-image://saved/" + note.imageId;
    const thumbnail = document.createElement("img");
    thumbnail.loading = "lazy";
    thumbnail.alt = "Open full-size image" + (note.body ? ": " + note.body.slice(0, 120) : "");
    thumbnail.src = url + "/thumb";
    const open = document.createElement("button");
    open.type = "button";
    open.className = "image-thumb";
    open.append(thumbnail);
    open.addEventListener("click", () => { fullImage.src = url + "/full"; viewer.showModal(); });
    row.append(open);
  }
  row.append(body, edit);
  if (note.versions.length > 1) {
    const history = document.createElement("details");
    history.className = "version-history";
    history.dataset.noteId = note.id;
    history.open = historyOpen ?? note.versions.some(version => version.matchesSearch);
    const summary = document.createElement("summary");
    summary.textContent = `Version history (${note.versions.length})`;
    const versions = document.createElement("ol");
    note.versions.forEach((version, index) => {
      const item = document.createElement("li");
      item.append(document.createTextNode(`${index === 0 ? "Current" : `Version ${note.versions.length - index}`} · `), displayTime(version.savedAt));
      if (version.matchesSearch) item.append(" · Search match");
      const text = document.createElement("p");
      text.textContent = version.body;
      item.append(text);
      if (index > 0 && version.body !== note.body) {
        const restore = document.createElement("button");
        restore.type = "button";
        restore.className = "quiet";
        restore.textContent = "Restore this version";
        restore.addEventListener("click", () => openEditor(note, restore, index));
        item.append(restore);
      }
      versions.append(item);
    });
    history.append(summary, versions);
    row.append(history);
  }
  return row;
}

function resultTime(event: SearchEvent): HTMLTimeElement {
  return amendmentTime(event.occurredAt, event.utcOffsetMinutes, zone.value as "recorded" | "utc" | "local");
}

const hitLabels = { session: "Session", caption: "Caption", note: "Note", correction: "Correction", "late-note": "Late note" };
function openHit(event: SearchEvent): void {
  resultButtonId = "open-" + event.id;
  if (event.sessionId === active?.id) {
    if (event.kind === "session") {
      element("active-return").hidden = false;
      element("session-name").tabIndex = -1;
      element("session-name").focus();
      return;
    }
    element("detail-heading").textContent = event.sessionTitle;
    element("detail-meta").replaceChildren("Event " + event.sequence + " · ", resultTime(event));
    element("detail-body").textContent = event.body || "(no caption)";
    const image = element<HTMLImageElement>("detail-image");
    image.hidden = !event.imageId;
    if (event.imageId) image.src = "note-image://saved/" + event.imageId + "/full";
    else image.removeAttribute("src");
    detail.showModal();
    return;
  }
  inspectedSession = event.sessionId;
  backToResults.hidden = false;
  element("timeline-heading").textContent = "Session timeline · " + event.sessionTitle;
  timeline?.revealOnUpdate(event.sessionId, event.id);
  void timeline?.update(event.sessionId, true);
}
function focusResult(): void {
  const trigger = document.getElementById(resultButtonId ?? "");
  const versions = trigger?.closest("details");
  if (versions) versions.open = true;
  (trigger ?? searchField).focus();
}
detail.addEventListener("close", focusResult);
element("active-return").addEventListener("click", () => {
  element("active-return").hidden = true;
  focusResult();
});
backToResults.addEventListener("click", () => {
  inspectedSession = null;
  backToResults.hidden = true;
  element("timeline-heading").textContent = "Session timeline";
  focusResult();
  void timeline?.update(sessionFilter.value && sessionFilter.value !== active?.id ? sessionFilter.value : null, true);
});

function openButton(event: SearchEvent, identifyVersion: boolean): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "quiet";
  button.id = "open-" + event.id;
  button.textContent = "Open " + hitLabels[event.kind].toLowerCase();
  if (identifyVersion) button.append(" · Event " + event.sequence + " · ", resultTime(event));
  button.addEventListener("click", () => openHit(event));
  return button;
}

function hitCard(hit: ArchiveHit, note: ArchiveNote | undefined, expanded?: boolean): HTMLLIElement {
  const event = hit.events[0];
  if (note) {
    const row = noteCard(note, expanded);
    if (hit.events.length === 1) {
      row.append(openButton(event, false), " ", resultTime(event));
    } else {
      const versions = document.createElement("details");
      const summary = document.createElement("summary");
      summary.textContent = "Open a recorded version (" + hit.events.length + ")";
      versions.append(summary);
      for (const match of hit.events) {
        const item = document.createElement("div");
        item.append(openButton(match, true), " ", match.body);
        versions.append(item);
      }
      row.append(versions);
    }
    return row;
  }
  const row = document.createElement("li");
  const meta = document.createElement("div");
  meta.className = "note-meta";
  meta.append(event.sessionTitle + " · " + hitLabels[event.kind] + " · ", resultTime(event));
  row.append(meta);
  if (event.kind !== "session") {
    for (const text of [event.originalBody === null ? null : "Original: " + (event.originalBody || "(no caption)"),
      event.body || "(no caption)", event.reason && "Reason: " + event.reason]) {
      if (text === null) continue;
      const line = document.createElement("p");
      line.className = "note-text";
      line.textContent = text;
      row.append(line);
    }
  }
  row.append(openButton(event, false));
  return row;
}

async function refresh(phaseOnly = false): Promise<void> {
  if (!phaseOnly) notesPending = true;
  const generation = ++reading;
  try {
    const query = panel ? "" : searchField.value.trim();
    const changes = archiveView.value === "amendments";
    const sessions = archiveView.value === "sessions";
    const result = await api.snapshot(panel ? "" : { search: query, sessionId: sessionFilter.value || null,
      view: sessions ? "sessions" : changes ? "changes" : "entries", zone: zone.value as ArchiveSearchQuery["zone"],
      type: sessions || changes ? "all" : entryType.value as ArchiveSearchQuery["type"],
      from: dateFrom.value, to: dateTo.value, cursor: cursors[pageNumber - 1], pageSize: Number(sizeField.value) });
    if (generation !== reading) return;
    if (!result.ok) { showStatus(result.error, true); return; }
    const previous = active;
    active = result.value.active;
    if (finishDialog.open && previous?.id !== active?.id) finishDialog.close("keep");
    observeDraft(result.value.draft);
    if (previous?.phase === "break" && previous.id === active?.id && active.phase === "focus") {
      showStatus("Focus resumed.");
    }
    startForm.hidden = Boolean(active);
    element("session").hidden = !active;
    element("session-name").textContent = active?.title ?? "";
    showClocks(result.value);
    breakForm.hidden = active?.phase !== "focus";
    if (active) {
      const labels = { focus: "Focus", paused: "Paused", break: "Break" };
      element("phase-name").textContent = active.phase ? labels[active.phase] : "Phase unknown";
      phaseButton.textContent = active.phase === "break" ? "End early" : active.phase === "focus" ? "Pause" : "Resume focus";
    }
    if (editDialog.open) updateEditControls();
    if (panel || !notesPending) return;
    notesPending = false;
    const page = result.value.archivePage!;
    const search = result.value.searchPage!;
    pageNumber = page.page;
    if (search.reset) {
      cursors = [null];
      showStatus("The archive changed. Showing the first page of results.");
    }
    nextCursor = search.next;
    element("type-filter").hidden = sessions || changes;
    const selected = sessionFilter.value;
    sessionFilter.replaceChildren(new Option("All sessions", ""), ...page.sessions.map(s =>
      new Option(s.title + " · " + new Date(s.startedAt).toLocaleString(), s.id)));
    sessionFilter.value = selected;
    const finished = page.sessions.filter(session => session.id !== active?.id);
    const finishedSelection = finished.some(session => session.id === selected);
    addLate.hidden = !finishedSelection;
    void timeline?.update(inspectedSession ?? (finishedSelection ? selected : null), finished.length > 0);
    element("pages").hidden = page.pages <= 1;
    element("result-count").textContent = page.total + (page.total === 1 ? " result" : " results");
    element("page-count").textContent = `Page ${page.page} of ${page.pages}`;
    prevPage.disabled = page.page <= 1;
    nextPage.disabled = page.page >= page.pages;
    const list = element("notes");
    checkEditBase(result.value.notes);
    const expanded = new Map<string, boolean>();
    if (query === lastRenderedQuery) {
      list.querySelectorAll<HTMLDetailsElement>("details[data-note-id]").forEach(history => {
        expanded.set(history.dataset.noteId!, history.open);
      });
    }
    lastRenderedQuery = query;
    const notes = new Map(result.value.notes.map(note => [note.id, note]));
    const cards = search.hits.map(hit => hitCard(hit, notes.get(hit.id), expanded.get(hit.id)));
    list.replaceChildren(...cards);
    const empty = element("empty");
    empty.hidden = cards.length !== 0;
    empty.textContent = changes ? "No matching changes after finish." : sessions ? "No matching sessions." : "No matching notes.";
  } catch {
    if (generation === reading) showStatus("Could not load the archive. Reopen the window to retry.", true);
  }
}

async function apply(action: Promise<import("./contracts").Reply<void>>): Promise<boolean> {
  try {
    const result = await action;
    if (!result.ok) { showStatus(result.error, true); return false; }
    return true;
  } catch {
    showStatus("The app could not confirm the change. Try again.", true);
    return false;
  }
}

addLate.addEventListener("click", () => {
  if (!sessionFilter.value || addLate.hidden) return;
  lateNote = { sessionId: sessionFilter.value, id: crypto.randomUUID() };
  editTrigger = addLate;
  element("edit-heading").textContent = "Add late note";
  element("edit-context").textContent = sessionFilter.selectedOptions[0].text;
  element("edit-conflict").hidden = true;
  element("edit-error").textContent = "";
  editField.value = editReason.value = "";
  updateEditControls();
  editDialog.showModal();
  editField.focus();
});
editField.addEventListener("input", updateEditControls);
element("cancel-edit").addEventListener("click", closeEditor);
editDialog.addEventListener("cancel", event => {
  event.preventDefault();
  if (!editSaving) closeEditor();
});
element("review-edit").addEventListener("click", () => {
  if (!competingVersion) return;
  editBase = competingVersion;
  competingVersion = null;
  element("edit-conflict").hidden = true;
  element("edit-error").textContent = "";
  updateEditControls();
  editField.focus();
});
editForm.addEventListener("submit", async event => {
  event.preventDefault();
  if ((!editBase && !lateNote) || editSubmit.disabled) return;
  editSaving = true;
  updateEditControls();
  element("edit-error").textContent = "";
  try {
    const reason = editReason.value.trim() || undefined;
    const result = lateNote ? await api.addLateNote({ ...lateNote, body: editField.value, reason })
      : await api.editNote({ id: editBase!.id, sessionId: editBase!.sessionId, body: editField.value,
          expectedUpdatedAt: editBase!.updatedAt, reason });
    if (!result.ok) {
      element("edit-error").textContent = result.error;
      await refresh();
      if (editBase) await fetchLatestNote(editBase.id);
      return;
    }
    showStatus(lateNote ? "Late note saved." : "Note saved.");
    await refresh();
    closeEditor();
  } catch {
    element("edit-error").textContent = "The app could not confirm the save. Try again.";
  } finally {
    editSaving = false;
    updateEditControls();
  }
});
editField.addEventListener("keydown", event => {
  if ((event.ctrlKey || event.metaKey) && event.key === "Enter" && !event.isComposing) {
    event.preventDefault();
    if (!editSubmit.disabled) editForm.requestSubmit();
  }
});

startForm.addEventListener("submit", async event => {
  event.preventDefault();
  const button = startForm.querySelector("button")!;
  button.disabled = true;
  if (await apply(api.start(titleField.value))) {
    titleField.value = "";
    showStatus("Session started.");
    await refresh();
    bodyField.focus();
  }
  button.disabled = false;
});

phaseButton.addEventListener("click", async () => {
  if (!active || phaseButton.disabled) return;
  phaseButton.disabled = true;
  const phase = active.phase === "focus" ? "paused" : "focus";
  if (await apply(api.changePhase({ sessionId: active.id, phase, expectedSequence: active.phaseSequence }))) {
    showStatus(phase === "paused" ? "Session paused." : "Focus resumed.");
  }
  await refresh(true);
  phaseButton.disabled = false;
});

breakLength.addEventListener("change", () => {
  const custom = breakLength.value === "custom";
  customMinutes.hidden = customMinutes.disabled = !custom;
  customMinutes.required = custom;
});

breakForm.addEventListener("submit", async event => {
  event.preventDefault();
  if (active?.phase !== "focus") return;
  const button = element<HTMLButtonElement>("start-break");
  if (button.disabled) return;
  button.disabled = true;
  const minutes = breakLength.value === "custom" ? customMinutes.valueAsNumber : Number(breakLength.value);
  if (await apply(api.startBreak({ sessionId: active.id, expectedSequence: active.phaseSequence, minutes }))) {
    showStatus("Break started.");
  }
  await refresh(true);
  button.disabled = false;
});

function chooseFinish(draft: NoteDraft): Promise<"save" | "discard" | "keep"> {
  element("finish-text").textContent = draft.body;
  element("finish-image").hidden = !imageId;
  element<HTMLButtonElement>("finish-save").disabled = !draft.body.trim() && !imageId;
  finishDialog.returnValue = "keep";
  const choice = new Promise<"save" | "discard" | "keep">(resolve => {
    finishDialog.addEventListener("close", () => {
      const value = finishDialog.returnValue;
      resolve(value === "save" || value === "discard" ? value : "keep");
    }, { once: true });
  });
  finishDialog.showModal();
  return choice;
}

finishButton.addEventListener("click", async () => {
  if (!active || finishButton.disabled) return;
  const sessionId = active.id;
  finishing = true;
  controls();
  try {
    if (!await flushDraft()) return;
    const result = await api.inspectFinishDraft(sessionId);
    if (!result.ok) { showStatus(result.error, true); return; }
    if (active?.id !== sessionId) return;
    const draft = result.value;
    observeDraft(draft);
    if (draftConflict()) return;
    const action = draft.body || imageId ? await chooseFinish(draft) : "empty";
    if (action === "keep" || active?.id !== sessionId) return;
    const input: import("./contracts").FinishDraft = { sessionId, expectedRevision: draft.revision, action, ...(action === "save" && { imageId }) };
    if (await apply(api.finish(input))) {
      clearImage();
      bodyField.value = "";
      showStatus("Session finished.");
    }
    await refresh();
  } catch {
    showStatus("Could not confirm the session finish. Check the archive and try again.", true);
    await refresh();
  } finally {
    finishing = false;
    reconcileDraft();
  }
});

bodyField.addEventListener("input", () => {
  window.clearTimeout(draftTimer);
  draftError = "";
  pendingNoteId = null;
  reconcileDraft();
  if (!draftConflict() && !orphanedDraft()) draftTimer = window.setTimeout(() => void flushDraft(), 500);
});
bodyField.addEventListener("blur", () => void flushDraft());
window.addEventListener("blur", () => void flushDraft());
clearDraft.addEventListener("click", () => {
  clearImage();
  useLatestDraft();
  showStatus("");
  controls();
});
noteForm.addEventListener("submit", event => {
  event.preventDefault();
  if (!saving) submission = submitNote();
});

async function submitNote(): Promise<void> {
  if (saveButton.disabled || !active || !baseDraft) return;
  if (!bodyField.value.trim() && !imageId) { showStatus("Enter a note or attach an image first.", true); return; }
  saving = true;
  window.clearTimeout(draftTimer);
  controls();
  try {
    // A blur may already be saving this text. Submit against its acknowledged revision.
    await draftWrite;
    if (baseDraft.sessionId !== active?.id || (draftConflict() && !pendingNoteId)) return;
    pendingNoteId ??= crypto.randomUUID();
    const note = { id: pendingNoteId, sessionId: active.id, body: bodyField.value, imageId, draftRevision: baseDraft.revision };
    if (await apply(api.addNote(note))) {
      clearImage();
      bodyField.value = "";
      baseDraft = { sessionId: note.sessionId, revision: note.draftRevision + 1, body: "" };
      if (active?.id === note.sessionId) observeDraft(baseDraft);
      draftError = "";
      showStatus("Note saved.");
    }
    await refresh();
  } finally {
    saving = false;
    reconcileDraft();
    if (!noteForm.hidden) bodyField.focus();
  }
  // A failed note insertion may still leave local text we can persist as a draft.
  if (pendingNoteId) await flushDraft();
}

// A quit can overlap a window close. Release input only after both requests end.
let editorHolds = 0;
api.onPrepareDraft(async reason => {
  editorHolds++;
  document.body.inert = true;
  await submission;
  if (reason === "finish" && (importing || imageId)) {
    showStatus("Finish in this window to include the image, or remove it first.", true);
    return false;
  }
  const ready = await flushDraft();
  if (!ready) showStatus("Your draft is still open. Resolve the draft or retry the save.", true);
  return ready;
}, () => {
  editorHolds--;
  document.body.inert = editorHolds > 0;
});

bodyField.addEventListener("keydown", event => {
  if ((event.ctrlKey || event.metaKey) && event.key === "Enter" && !event.isComposing) {
    event.preventDefault();
    if (!saveButton.disabled) noteForm.requestSubmit();
  }
});
element("switch").addEventListener("click", () => { void apply(api.show(panel ? "archive" : "panel")); });
function resetPage(): void {
  element("active-return").hidden = true;
  cursors = [null];
  nextCursor = null;
  pageNumber = 1;
  inspectedSession = null;
  backToResults.hidden = true;
  element("timeline-heading").textContent = "Session timeline";
  if (dateFrom.value && dateTo.value && dateFrom.value > dateTo.value) {
    dateTo.setCustomValidity("Choose an end date on or after the start date.");
    dateTo.reportValidity();
    ++reading;
    element("notes").replaceChildren();
    element("pages").hidden = element("empty").hidden = true;
    element("result-count").textContent = dateTo.validationMessage;
    return;
  }
  dateTo.setCustomValidity("");
  void refresh();
}
searchField.addEventListener("input", resetPage);
for (const field of [sessionFilter, archiveView, dateFrom, dateTo, entryType, zone, sizeField]) {
  field.addEventListener("change", resetPage);
}
const rebuild = element<HTMLButtonElement>("rebuild-search");
rebuild.addEventListener("click", async () => {
  rebuild.disabled = true;
  if (await apply(api.rebuildSearch())) {
    resetPage();
    showStatus("Search index rebuilt.");
  }
  rebuild.disabled = false;
});
function turnPage(direction: number): void {
  if (direction > 0 && !nextCursor || direction < 0 && pageNumber <= 1) return;
  prevPage.disabled = nextPage.disabled = true;
  if (direction > 0) cursors[pageNumber] = nextCursor;
  pageNumber += direction;
  void refresh();
}
prevPage.addEventListener("click", () => turnPage(-1));
nextPage.addEventListener("click", () => turnPage(1));
const unsubscribe = api.onChange(phaseOnly => void refresh(phaseOnly));
const unsubscribeDraft = api.onDraftChange(draft => {
  if (draft.sessionId === active?.id) observeDraft(draft);
  else void refresh(true);
});
document.addEventListener("visibilitychange", () => {
  if (document.hidden) void flushDraft();
  else void refresh(true);
});
window.addEventListener("pagehide", () => {
  window.clearInterval(clockInterval);
  unsubscribe();
  unsubscribeMini();
  unsubscribeDraft();
  window.clearTimeout(draftTimer);
}, { once: true });
void refresh();
void api.getDataLocation().then(result => {
  const path = element<HTMLElement>("archive-path");
  if (result.ok) path.textContent = result.value;
  else path.textContent = "Archive location is unavailable. Check local storage permissions.";
}).catch(() => {
  element<HTMLElement>("archive-path").textContent = "Archive location is unavailable. Check local storage permissions.";
});

