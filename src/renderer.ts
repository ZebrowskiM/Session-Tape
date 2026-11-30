function element<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing UI element: ${id}`);
  return node as T;
}

const api = window.sessionTape;
const panel = new URLSearchParams(location.search).get("view") === "panel";
const startForm = element<HTMLFormElement>("start-form");
const noteForm = element<HTMLFormElement>("note-form");
const titleField = element<HTMLInputElement>("title");
const bodyField = element<HTMLTextAreaElement>("note");
const searchField = element<HTMLInputElement>("search");
const sessionFilter = element<HTMLSelectElement>("session-filter");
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
const finishButton = element<HTMLButtonElement>("finish");
const clearDraft = element<HTMLButtonElement>("clear-draft");
const notice = element("status");
let active: import("./contracts").Session | null = null;
let draftSession: string | null = null;
let pendingNote: import("./contracts").NoteInput | null = null;
let imageId: string | undefined;
let importing = false;
let editingNoteId: string | null = null;
let editDraft = "";
let editSaving = false;
let reading = 0;
let saving = false;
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

document.body.classList.toggle("panel", panel);
element("heading").textContent = panel ? "Quick note" : "Session archive";
element("switch").textContent = panel ? "Open archive" : "Open panel";
const hidePanel = element<HTMLButtonElement>("hide-panel");
hidePanel.hidden = !panel;
hidePanel.addEventListener("click", () => { void apply(api.hidePanel()); });
element("archive").hidden = panel;
finishButton.hidden = panel;
element("shortcut").textContent = /mac/i.test(navigator.platform) ? "⌘ + Enter" : "Ctrl + Enter";
element("snip-hint").textContent = /Win/i.test(navigator.platform) ? "Win + Shift + S to snip. Copy your marked-up image and paste it here."
  : /Mac/i.test(navigator.platform) ? "Control + Shift + Command + 4 to copy a selection. Paste it here."
  : "Use your desktop screenshot tool, then paste here or choose a PNG or JPEG.";

function showStatus(message: string, error = false): void {
  notice.textContent = message;
  notice.classList.toggle("error", error);
}

function controls(): void {
  const orphan = Boolean((bodyField.value || imageId || importing) && draftSession && draftSession !== active?.id);
  noteForm.hidden = !active && !orphan;
  saveButton.disabled = saving || importing || !active || orphan;
  chooseImage.disabled = saveButton.disabled;
  removeImage.disabled = saving || importing;
  clearDraft.disabled = saving || importing;
  bodyField.required = !imageId;
  clearDraft.hidden = !orphan;
  if (orphan) showStatus("The original session is closed. Copy any text you need, then clear this draft.", true);
}

async function attachFile(file: File): Promise<void> {
  if (chooseImage.disabled || !active) return;
  if (file.size > 20 * 1024 * 1024) { showStatus("Choose a PNG or JPEG up to 20 MiB.", true); return; }
  const sessionId = active.id;
  draftSession = sessionId;
  importing = true;
  controls();
  try {
    const result = await api.prepareImage(sessionId, new Uint8Array(await file.arrayBuffer()));
    if (!result.ok) { showStatus(result.error, true); return; }
    imageId = result.value.id;
    pendingNote = null;
    preview.src = result.value.preview;
    element("image-draft").hidden = false;
    showStatus("Image attached. Add an optional caption, then save.");
  } catch {
    showStatus("Could not load the image. Try choosing the file again.", true);
  } finally {
    importing = false;
    if (!imageId && !bodyField.value) draftSession = null;
    controls();
  }
}

function clearImage(): void {
  if (imageId) void api.discardImage(imageId).catch(() => {});
  imageId = undefined;
  pendingNote = null;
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
  if (!bodyField.value) draftSession = null;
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

async function refresh(phaseOnly = false): Promise<void> {
  if (!phaseOnly) notesPending = true;
  const generation = ++reading;
  try {
    const result = await api.snapshot(panel ? "" : { search: searchField.value, sessionId: sessionFilter.value || null,
      page: pageNumber, pageSize: Number(sizeField.value) });
    if (generation !== reading) return;
    if (!result.ok) { showStatus(result.error, true); return; }
    const previous = active;
    active = result.value.active;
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
    controls();
    if (panel || !notesPending) return;
    notesPending = false;
    const page = result.value.archivePage!;
    pageNumber = page.page;
    const selected = sessionFilter.value;
    sessionFilter.replaceChildren(new Option("All sessions", ""), ...page.sessions.map(s =>
      new Option(s.title + " · " + new Date(s.startedAt).toLocaleString(), s.id)));
    sessionFilter.value = selected;
    element("pages").hidden = page.pages <= 1;
    element("page-count").textContent = `Page ${page.page} of ${page.pages} · ${page.total} notes`;
    prevPage.disabled = page.page <= 1;
    nextPage.disabled = page.page >= page.pages;
    const list = element("notes");
    const cards = result.value.notes.map(note => {
      const row = document.createElement("li");
      const meta = document.createElement("div");
      meta.className = "note-meta";
      const time = document.createElement("time");
      time.dateTime = note.createdAt;
      time.textContent = new Date(note.createdAt).toLocaleString();
      meta.append(note.sessionTitle + " · ", time);
      if (note.updatedAt !== note.createdAt) {
        const updated = document.createElement("time");
        updated.dateTime = note.updatedAt;
        updated.textContent = ` · Updated ${new Date(note.updatedAt).toLocaleString()}`;
        meta.append(updated);
      }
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
      if (editingNoteId === note.id) {
        const editor = document.createElement("textarea");
        editor.className = "note-edit";
        editor.maxLength = 16000;
        editor.rows = 4;
        editor.value = editDraft;
        editor.addEventListener("input", () => { editDraft = editor.value; });
        const actions = document.createElement("div");
        actions.className = "edit-actions";
        const save = document.createElement("button");
        save.type = "button";
        save.textContent = "Save edit";
        save.disabled = editSaving;
        save.addEventListener("click", async () => {
          if (editSaving || (!editDraft.trim() && !note.imageId)) {
            showStatus("Enter a note first.", true);
            return;
          }
          editSaving = true;
          save.disabled = true;
          const ok = await apply(api.editNote({
            id: note.id,
            body: editDraft,
            expectedUpdatedAt: note.updatedAt,
          }));
          editSaving = false;
          if (!ok) { save.disabled = false; return; }
          editingNoteId = null;
          editDraft = "";
          showStatus("Note updated.");
          await refresh();
        });
        const cancel = document.createElement("button");
        cancel.type = "button";
        cancel.className = "quiet";
        cancel.textContent = "Cancel";
        cancel.addEventListener("click", () => {
          editingNoteId = null;
          editDraft = "";
          void refresh();
        });
        actions.append(save, cancel);
        row.append(editor, actions);
      } else {
        const body = document.createElement("p");
        body.className = "note-text";
        body.textContent = note.body;
        const actions = document.createElement("div");
        actions.className = "note-actions";
        const edit = document.createElement("button");
        edit.type = "button";
        edit.className = "quiet";
        edit.textContent = "Edit";
        edit.addEventListener("click", () => {
          editingNoteId = note.id;
          editDraft = note.body;
          void refresh();
        });
        actions.append(edit);
        if (note.versions.length > 1) {
          const history = document.createElement("details");
          history.className = "version-history";
          const summary = document.createElement("summary");
          summary.textContent = `Version history (${note.versions.length})`;
          const versions = document.createElement("ol");
          for (const version of note.versions) {
            const item = document.createElement("li");
            const savedAt = document.createElement("time");
            savedAt.dateTime = version.savedAt;
            savedAt.textContent = new Date(version.savedAt).toLocaleString();
            const versionBody = document.createElement("p");
            versionBody.textContent = version.body;
            item.append(savedAt, versionBody);
            versions.append(item);
          }
          history.append(summary, versions);
          actions.append(history);
        }
        row.append(body, actions);
      }
      return row;
    });
    list.replaceChildren(...cards);
    const empty = element("empty");
    empty.hidden = cards.length !== 0;
    empty.textContent = searchField.value.trim() || selected ? "No matching notes." : "Saved notes will appear here.";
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

finishButton.addEventListener("click", async () => {
  if (!active) return;
  if (bodyField.value.trim() || imageId || importing) { showStatus("Save or clear your draft before finishing this session.", true); return; }
  finishButton.disabled = true;
  if (await apply(api.finish(active.id))) { showStatus("Session finished."); await refresh(); }
  finishButton.disabled = false;
});

bodyField.addEventListener("input", () => {
  if (!bodyField.value && !imageId && !importing) draftSession = null;
  else if (!draftSession) draftSession = active?.id ?? null;
  pendingNote = null;
  controls();
});
clearDraft.addEventListener("click", () => {
  clearImage();
  bodyField.value = "";
  draftSession = null;
  pendingNote = null;
  showStatus("");
  controls();
});
noteForm.addEventListener("submit", async event => {
  event.preventDefault();
  if (saving || importing || !active || (draftSession && draftSession !== active.id)) return;
  if (!bodyField.value.trim() && !imageId) { showStatus("Enter a note or attach an image first.", true); return; }
  pendingNote ??= { id: crypto.randomUUID(), sessionId: active.id, body: bodyField.value, imageId };
  saving = true;
  bodyField.readOnly = true;
  controls();
  if (await apply(api.addNote(pendingNote))) {
    clearImage();
    bodyField.value = "";
    draftSession = null;
    pendingNote = null;
    showStatus("Note saved.");
    await refresh();
  }
  bodyField.readOnly = false;
  saving = false;
  controls();
  if (!noteForm.hidden) bodyField.focus();
});

bodyField.addEventListener("keydown", event => {
  if ((event.ctrlKey || event.metaKey) && event.key === "Enter" && !event.isComposing) {
    event.preventDefault();
    if (!saveButton.disabled) noteForm.requestSubmit();
  }
});
element("switch").addEventListener("click", () => { void apply(api.show(panel ? "archive" : "panel")); });
function resetPage(): void { pageNumber = 1; void refresh(); }
searchField.addEventListener("input", resetPage);
sessionFilter.addEventListener("change", resetPage);
sizeField.addEventListener("change", resetPage);
function turnPage(direction: number): void {
  prevPage.disabled = nextPage.disabled = true;
  pageNumber += direction;
  void refresh();
}
prevPage.addEventListener("click", () => turnPage(-1));
nextPage.addEventListener("click", () => turnPage(1));
const unsubscribe = api.onChange(phaseOnly => void refresh(phaseOnly));
document.addEventListener("visibilitychange", () => { if (!document.hidden) void refresh(true); });
window.addEventListener("pagehide", () => {
  window.clearInterval(clockInterval);
  unsubscribe();
  unsubscribeMini();
}, { once: true });
void refresh();
