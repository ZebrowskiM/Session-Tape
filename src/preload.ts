import { contextBridge, ipcRenderer } from "electron";
import type { NoteDraft, SessionTape } from "./contracts";

const bridge: SessionTape = {
  previewBackup: scope => ipcRenderer.invoke("backup:preview", scope),
  saveBackup: (scope, expectedRevision) => ipcRenderer.invoke("backup:save", { scope, expectedRevision }),
  previewMarkdownReport: sessionId => ipcRenderer.invoke("report:preview-markdown", sessionId),
  exportMarkdownZip: (sessionId, includeImages, expectedEventCount) => ipcRenderer.invoke("report:export-markdown", { sessionId, includeImages, expectedEventCount }),
  exportReportPdf: (sessionId, includeImages, expectedEventCount) => ipcRenderer.invoke("report:export-pdf", { sessionId, includeImages, expectedEventCount }),
  getDataLocation: () => ipcRenderer.invoke("app:data-location"),
  prepareImage: (sessionId, bytes) => ipcRenderer.invoke("image:prepare", { sessionId, bytes }),
  discardImage: id => ipcRenderer.invoke("image:discard", id),
  rebuildSearch: () => ipcRenderer.invoke("archive:rebuild-search"),
  snapshot: query => ipcRenderer.invoke("archive:snapshot", query),
  note: id => ipcRenderer.invoke("note:read", id),
  sessionEvents: query => ipcRenderer.invoke("session:events", query),
  start: title => ipcRenderer.invoke("session:start", title),
  changePhase: input => ipcRenderer.invoke("session:phase", input),
  startBreak: input => ipcRenderer.invoke("session:break", input),
  inspectFinishDraft: id => ipcRenderer.invoke("session:finish-draft", id),
  finish: input => ipcRenderer.invoke("session:finish", input),
  addNote: note => ipcRenderer.invoke("note:add", note),
  readDraft: sessionId => ipcRenderer.invoke("draft:read", sessionId),
  saveDraft: input => ipcRenderer.invoke("draft:save", input),
  addLateNote: note => ipcRenderer.invoke("note:late", note),
  editNote: note => ipcRenderer.invoke("note:edit", note),
  show: view => ipcRenderer.invoke("window:show", view),
  hidePanel: () => ipcRenderer.invoke("window:hide-panel"),
  isMini: () => ipcRenderer.invoke("window:is-mini"),
  onMiniChange: listener => {
    const notify = (_event: Electron.IpcRendererEvent, mini: boolean) => listener(mini);
    ipcRenderer.on("window:mini-changed", notify);
    return () => ipcRenderer.removeListener("window:mini-changed", notify);
  },
  onPrepareDraft: (prepare, release) => {
    ipcRenderer.on("draft:prepare", async (event, reason) => {
      const port = event.ports[0];
      port.addEventListener("close", () => release(), { once: true });
      port.start();
      try { port.postMessage(await prepare(reason)); }
      catch { port.postMessage(false); }
    });
  },
  onDraftChange: listener => {
    const notify = (_event: Electron.IpcRendererEvent, draft: NoteDraft) => listener(draft);
    ipcRenderer.on("draft:changed", notify);
    return () => ipcRenderer.removeListener("draft:changed", notify);
  },
  onChange: listener => {
    const notify = (_event: Electron.IpcRendererEvent, phaseOnly: boolean) => listener(phaseOnly);
    ipcRenderer.on("archive:changed", notify);
    return () => ipcRenderer.removeListener("archive:changed", notify);
  },
};

contextBridge.exposeInMainWorld("sessionTape", bridge);
