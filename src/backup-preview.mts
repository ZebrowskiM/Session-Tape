import type { BackupPreview, BackupScope } from "./contracts";
import { element } from "./dom.mjs";

export function bindBackupPreview(sessions: HTMLSelectElement, selected: () => string): void {
  const dialog = element<HTMLDialogElement>("backup-dialog");
  const scope = element<HTMLSelectElement>("backup-scope");
  const preview = element("backup-preview");
  const status = element("backup-status");
  const result = element("backup-result");
  const retry = element<HTMLButtonElement>("backup-retry");
  const cancel = element<HTMLButtonElement>("backup-cancel");
  const save = element<HTMLButtonElement>("backup-save");
  let current: BackupPreview | null = null;
  let request = 0;
  let saving = false;

  async function load(message = ""): Promise<void> {
    const generation = ++request;
    current = null;
    save.disabled = preview.hidden = retry.hidden = true;
    if (scope.selectedIndex < 0) {
      status.textContent = "That session is unavailable. Choose what to back up.";
      return;
    }
    status.textContent = "Checking backup contents…";
    const selection: BackupScope = scope.value
      ? { kind: "session", sessionId: scope.value } : { kind: "archive" };
    try {
      const reply = await window.sessionTape.previewBackup(selection);
      if (generation !== request || !dialog.open) return;
      if (!reply.ok) throw new Error(reply.error);
      current = reply.value;
      element("backup-selection").textContent = current.scope.kind === "archive"
        ? "Entire archive, regardless of search filters." : "Only " + scope.selectedOptions[0].text;
      element("backup-sessions").textContent = String(current.sessions);
      element("backup-notes").textContent = String(current.notes);
      element("backup-images").textContent = String(current.images);
      element("backup-active").textContent = current.openSession ? "Open session · " + current.openSession : "";
      element("backup-draft").textContent = { text: "Included", cleared: "Cleared revision only", none: "None" }[current.draft];
      element("backup-checkpoint").textContent = current.checkpoint ? "Included" : "None";
      preview.hidden = false;
      save.disabled = false;
      status.textContent = message;
    } catch (error) {
      if (generation !== request || !dialog.open) return;
      current = null;
      status.textContent = error instanceof Error ? error.message : "Could not load the backup preview.";
      retry.hidden = false;
    }
  }

  element("backup-open").addEventListener("click", () => {
    result.textContent = "";
    scope.replaceChildren(new Option("Entire archive", ""), ...Array.from(sessions.options)
      .filter(option => option.value).map(option => new Option(option.text, option.value)));
    scope.value = selected();
    dialog.showModal();
    void load();
  });
  scope.addEventListener("change", () => void load());
  retry.addEventListener("click", () => void load());
  cancel.addEventListener("click", () => dialog.close());
  dialog.addEventListener("cancel", event => { if (saving) event.preventDefault(); });
  dialog.addEventListener("close", () => {
    if (dialog.open) return;
    ++request;
    current = null;
  });
  save.addEventListener("click", async () => {
    if (!current || saving || save.disabled) return;
    saving = save.disabled = scope.disabled = cancel.disabled = true;
    status.textContent = "Saving and verifying backup…";
    try {
      const reply = await window.sessionTape.saveBackup(current.scope, current.revision);
      if (!reply.ok) { status.textContent = reply.error; return; }
      switch (reply.value.status) {
        case "changed":
          await load("The selected data changed. Review the updated preview before saving.");
          break;
        case "canceled":
          status.textContent = "Save canceled.";
          break;
        case "saved":
          dialog.close();
          result.textContent = `Saved and verified ${reply.value.fileName}.`;
          break;
      }
    } catch {
      status.textContent = "Could not save the backup. Try again.";
    } finally {
      saving = scope.disabled = cancel.disabled = false;
      save.disabled = !current;
      if (dialog.open) (current ? save : retry).focus();
    }
  });
}
