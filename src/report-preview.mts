import type { SessionReportSnapshot } from "./contracts";
import { element } from "./dom.mjs";
import { renderMarkdownReport } from "./report-markdown.mjs";

export function bindReportPreview(selectedSession: () => string | null): void {
  const open = element<HTMLButtonElement>("export-report");
  const dialog = element<HTMLDialogElement>("report-dialog");
  const preview = element("report-preview");
  const images = element<HTMLInputElement>("report-images");
  const source = element("report-text");
  const status = element("report-status");
  const retry = element<HTMLButtonElement>("report-retry");
  const cancel = element<HTMLButtonElement>("report-cancel");
  const saveZip = element<HTMLButtonElement>("report-save");
  const savePdf = element<HTMLButtonElement>("report-save-pdf");
  let snapshot: SessionReportSnapshot | null = null;
  let request = 0;
  let saving = false;

  function render(): void {
    if (!snapshot) return;
    const count = snapshot.counts.attachments;
    images.disabled = count === 0;
    element("report-image-count").textContent = count === 0 ? "No images in this session." :
      `${count} ${count === 1 ? "image" : "images"} ${images.checked ? "included" : "omitted"}. Captions are included.`;
    try {
      source.textContent = renderMarkdownReport(snapshot, { includeImages: images.checked }).markdown;
      saveZip.disabled = savePdf.disabled = false;
    } catch {
      source.textContent = "";
      saveZip.disabled = savePdf.disabled = true;
      status.textContent = "Could not prepare this report. Check the image choice or retry the preview.";
      retry.hidden = false;
    }
  }

  async function load(id: string, message = ""): Promise<void> {
    const generation = ++request;
    snapshot = null;
    preview.hidden = retry.hidden = true;
    saveZip.disabled = savePdf.disabled = true;
    status.textContent = "Loading report…";
    try {
      const result = await window.sessionTape.previewMarkdownReport(id);
      if (generation !== request || !dialog.open) return;
      if (!result.ok) throw new Error(result.error);
      snapshot = result.value;
      const { counts, session } = snapshot;
      element("report-title").textContent = session.title;
      element("report-events").textContent = String(counts.originalEvents);
      element("report-notes").textContent = String(counts.originalNotes);
      element("report-amendments").textContent = String(counts.amendments);
      preview.hidden = false;
      status.textContent = message;
      render();
    } catch (error) {
      if (generation !== request || !dialog.open) return;
      status.textContent = error instanceof Error ? error.message : "Could not load the report preview.";
      retry.hidden = false;
    }
  }

  open.addEventListener("click", () => {
    const id = selectedSession();
    if (!id) return;
    element("report-result").textContent = "";
    images.checked = false;
    element<HTMLDetailsElement>("report-source").open = false;
    retry.onclick = () => { void load(id); };
    dialog.showModal();
    void load(id);
  });
  images.addEventListener("change", () => {
    status.textContent = "";
    retry.hidden = true;
    render();
  });
  cancel.addEventListener("click", () => dialog.close());
  dialog.addEventListener("cancel", event => { if (saving) event.preventDefault(); });
  dialog.addEventListener("close", () => {
    if (dialog.open) return;
    ++request;
    snapshot = null;
    source.textContent = "";
  });
  async function save(button: HTMLButtonElement): Promise<void> {
    if (!snapshot || saving || button.disabled) return;
    const { session, counts } = snapshot;
    saving = true;
    saveZip.disabled = savePdf.disabled = images.disabled = cancel.disabled = true;
    status.textContent = "Saving report…";
    try {
      const exportReport = button === savePdf ? window.sessionTape.exportReportPdf : window.sessionTape.exportMarkdownZip;
      const result = await exportReport(session.id, images.checked, counts.originalEvents + counts.amendments);
      if (!result.ok) { status.textContent = result.error; return; }
      if (result.value.status === "changed") {
        await load(session.id, "This session changed. Review the updated report before saving.");
      } else if (result.value.status === "canceled") {
        status.textContent = "Save canceled.";
      } else {
        dialog.close();
        element("report-result").textContent = `Saved ${result.value.fileName}.`;
      }
    } catch {
      status.textContent = "Could not save the report. Try again.";
    } finally {
      saving = false;
      cancel.disabled = false;
      if (dialog.open && snapshot) {
        images.disabled = snapshot.counts.attachments === 0;
        saveZip.disabled = savePdf.disabled = !retry.hidden;
        if (!button.disabled) button.focus();
      }
    }
  }
  saveZip.addEventListener("click", () => void save(saveZip));
  savePdf.addEventListener("click", () => void save(savePdf));
}
