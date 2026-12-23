import { app, BrowserWindow, dialog, ipcMain, Menu, powerMonitor, protocol, screen, session, Tray } from "electron";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Reply, View } from "./contracts";
import { HEARTBEAT_MS, InputError, Store } from "./store";
import { prepareImage, type PreparedImage } from "./note-image";
import { fitPanelToDisplay, watchPanelDisplay } from "./panel-bounds";
import { withPreparedEditors } from "./prepare-editors";
import { PanelPlacement } from "./panel-placement";

const windows = new Map<View, BrowserWindow>();
const draftImages = new WeakMap<BrowserWindow, { sessionId: string; image: PreparedImage }>();
protocol.registerSchemesAsPrivileged(["note-image", "session-report"].map(scheme => ({
  scheme, privileges: { standard: true, secure: true },
})));
let store: Store | undefined;
let databasePath: string;
let breakTimeout: NodeJS.Timeout | undefined;
let checkpointTimer: NodeJS.Timeout | undefined;
let wakeRetry: NodeJS.Timeout | undefined;
const page = join(__dirname, "../ui/index.html");
let miniPanel = false;
let placement: PanelPlacement;
let tray: Tray | undefined;
let savingBackup = false;
let preparingQuit = false;
let quitApproved = false;
const canPositionPanel = process.platform !== "linux" || process.env.XDG_SESSION_TYPE === "x11";

function showWindow(view: View, mini = false): BrowserWindow {
  const existing = windows.get(view);
  if (existing) {
    if (existing.isMinimized()) existing.restore();
    if (view === "panel" && miniPanel !== mini) {
      placement.remember(existing, miniPanel);
      miniPanel = mini;
      existing.setMinimumSize(330, mini ? 180 : 320);
      const size = placement.size(mini);
      if (canPositionPanel) fitPanelToDisplay(existing, screen, size);
      else existing.setSize(size.width, size.height);
      existing.webContents.send("window:mini-changed", mini);
    }
    existing.show();
    existing.focus();
    return existing;
  }

  const compact = view === "panel";
  if (compact) miniPanel = mini;
  const win = new BrowserWindow({
    title: compact ? "Session Tape · Quick note" : "Session Tape",
    ...(compact ? placement.openingBounds(mini, screen) : { width: 880, height: 760 }),
    minWidth: compact ? 330 : 470, minHeight: compact ? (mini ? 180 : 320) : 480,
    show: false, backgroundColor: "#f5f0e5", autoHideMenuBar: true,
    alwaysOnTop: compact && canPositionPanel,
    webPreferences: {
      preload: join(__dirname, "preload.js"),
      sandbox: true, contextIsolation: true, nodeIntegration: false,
    },
  });
  windows.set(view, win);
  let preparingClose = false;
  let closeApproved = false;
  win.on("close", event => {
    if (view === "archive" && savingBackup) { event.preventDefault(); return; }
    if (closeApproved || quitApproved || win.webContents.isCrashed()) return;
    event.preventDefault();
    if (preparingClose || preparingQuit) return;
    preparingClose = true;
    void withPreparedEditors([win], "close", () => {
      closeApproved = true;
      win.close();
    }).catch(error => console.warn("Window stayed open.", error.message))
      .finally(() => { preparingClose = false; });
  });
  if (compact) {
    if (canPositionPanel) watchPanelDisplay(win, screen);
    let saveTimer: NodeJS.Timeout | undefined;
    const save = () => {
      clearTimeout(saveTimer);
      placement.remember(win, miniPanel);
      placement.save();
    };
    const scheduleSave = () => {
      clearTimeout(saveTimer);
      saveTimer = setTimeout(save, 300);
    };
    win.on("move", scheduleSave);
    win.on("resize", scheduleSave);
    win.on("close", save);
    win.once("closed", () => clearTimeout(saveTimer));
  }
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", event => event.preventDefault());
  win.once("ready-to-show", () => win.show());
  win.on("closed", () => windows.delete(view));
  void win.loadFile(page, { query: { view } }).catch(() => {
    if (!win.isDestroyed()) {
      dialog.showErrorBox("Session Tape", "The bundled window could not be opened.");
      win.destroy();
    }
  });
  return win;
}

function notifyWindows(phaseOnly: boolean): void {
  for (const win of windows.values()) win.webContents.send("archive:changed", phaseOnly);
}

function installTray(): void {
  try {
    tray = new Tray(join(__dirname, "../ui/tray.png"));
    tray.setToolTip("Session Tape");
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: "Show panel", click: () => showWindow("panel", windows.has("panel") && miniPanel) },
      { label: "Open archive", click: () => showWindow("archive") },
      { type: "separator" },
      { label: "Quit Session Tape", click: () => app.quit() },
    ]));
  } catch (error) {
    tray?.destroy();
    tray = undefined;
    console.warn("Could not install the Session Tape tray icon.", error);
  }
}

function checkpoint(source: "heartbeat" | "quit"): void {
  try {
    store?.checkpoint(source);
  } catch (error) {
    console.error("Could not save the session checkpoint.", error);
  }
}

function scheduleBreak(db: Store): void {
  clearTimeout(breakTimeout);
  const remaining = db.breakRemainingMs();
  if (remaining === null) return;
  const expire = () => {
    try {
      if (db.expireBreak()) notifyWindows(true);
      scheduleBreak(db);
    } catch (error) {
      console.error("Could not record the break deadline.", error);
      breakTimeout = setTimeout(expire, 1000);
    }
  };
  breakTimeout = setTimeout(expire, Math.min(remaining, 2_147_483_647));
}

function handleWake(db: Store): void {
  clearTimeout(wakeRetry);
  try {
    if (db.wake()) notifyWindows(true);
    scheduleBreak(db);
  } catch (error) {
    console.error("Could not save the wake observation. Retrying.", error);
    wakeRetry = setTimeout(() => handleWake(db), 1000);
  }
}

function register<T>(channel: string, run: (payload: unknown, win: BrowserWindow) => T | Promise<T>, changes?: "archive" | "phase"): void {
  ipcMain.handle(channel, async (event, payload: unknown): Promise<Reply<T>> => {
    const trusted = [...windows.entries()].find(([view, win]) =>
      win.webContents === event.sender && event.senderFrame === win.webContents.mainFrame &&
      event.senderFrame.url === pathToFileURL(page).href + "?view=" + view
    );
    if (!trusted) return { ok: false, error: "Unrecognized application window." };
    try {
      const value = await run(payload, trusted[1]);
      if (changes) {
        notifyWindows(changes === "phase");
        scheduleBreak(store!);
      }
      return { ok: true, value };
    } catch (error) {
      const message = error instanceof InputError ? error.message : "The operation failed. Check local storage and try again.";
      return { ok: false, error: message };
    }
  });
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => { if (app.isReady() && store) showWindow("archive"); });
  app.whenReady().then(() => {
    placement = new PanelPlacement(join(app.getPath("userData"), "panel-placement.json"), canPositionPanel);
    databasePath = join(app.getPath("userData"), "session-tape.sqlite");
    const db = new Store(databasePath, undefined, {
      onPhaseChange() {
        clearTimeout(breakTimeout);
        notifyWindows(true);
      },
    });
    store = db;
    powerMonitor.on("suspend", () => {
      clearTimeout(breakTimeout);
      clearTimeout(wakeRetry);
      try {
        db.suspend();
      } catch (error) {
        console.error("Could not save the suspend checkpoint. It will be retried on wake.", error);
      }
      notifyWindows(true);
    });
    powerMonitor.on("resume", () => handleWake(db));
    checkpointTimer = setInterval(() => checkpoint("heartbeat"), HEARTBEAT_MS);
    protocol.handle("note-image", request => {
      const match = /^note-image:\/\/saved\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/(thumb|full)$/.exec(request.url);
      const image = match && db.noteImage(match[1], match[2] === "thumb");
      return image ? new Response(new Uint8Array(image.bytes), { headers: { "Content-Type": image.mime } })
        : new Response(null, { status: 404 });
    });
    scheduleBreak(db);
    session.defaultSession.setPermissionRequestHandler((_contents, _permission, respond) => respond(false));
    session.defaultSession.setPermissionCheckHandler(() => false);
    register("app:data-location", () => databasePath);
    register("archive:rebuild-search", () => db.rebuildSearch(), "archive");
    register("archive:snapshot", query => db.snapshot(query));
    register("note:read", id => db.note(id));
    register("session:events", query => db.sessionEvents(query));
    register("backup:preview", (scope, win) => {
      if (win !== windows.get("archive")) throw new InputError("Preview backups from the archive window.");
      return db.previewBackup(scope);
    });
    register("backup:save", async (input, win) => {
      if (win !== windows.get("archive")) throw new InputError("Save backups from the archive window.");
      if (savingBackup || preparingQuit) throw new InputError("Wait for the current operation to finish.");
      savingBackup = true;
      try {
        const { saveBackup } = await import("./backup-zip");
        return await saveBackup(db, input, () => dialog.showSaveDialog(win, {
          title: "Save Session Tape backup", defaultPath: "session-tape-backup.zip",
          filters: [{ name: "ZIP backup", extensions: ["zip"] }],
          properties: ["showOverwriteConfirmation", "createDirectory"],
        }));
      } finally {
        savingBackup = false;
      }
    });
    register("report:preview-markdown", (id, win) => {
      if (win !== windows.get("archive")) throw new InputError("Preview reports from the archive window.");
      return db.reportSnapshot(id);
    });
    for (const format of ["markdown", "pdf"] as const) {
      register(`report:export-${format}`, async (input, win) => {
        if (win !== windows.get("archive")) throw new InputError("Export reports from the archive window.");
        const pdf = format === "pdf";
        const extension = pdf ? "pdf" : "zip";
        const chooseDestination = () => dialog.showSaveDialog(win, {
          title: pdf ? "Save PDF report" : "Save Markdown report", defaultPath: `session-report.${extension}`,
          filters: [{ name: pdf ? "PDF document" : "ZIP archive", extensions: [extension] }],
          properties: ["showOverwriteConfirmation", "createDirectory"],
        });
        const save = pdf ? (await import("./report-pdf")).exportReportPdf : (await import("./report-zip")).exportMarkdownZip;
        return save(db, input, chooseDestination);
      });
    }
    register("session:start", title => db.start(title), "archive");
    register("session:phase", input => db.changePhase(input), "phase");
    register("session:break", input => db.startBreak(input), "phase");
    const peers = (sender: BrowserWindow) => [...windows.values()].filter(win => win !== sender);
    register("session:finish-draft", (id, win) => withPreparedEditors(peers(win), "finish", () => db.readDraft(id)));
    register("session:finish", (input, win) => withPreparedEditors(peers(win), "finish", () => {
      const id = typeof input === "string" ? input : (input as { sessionId?: unknown } | null)?.sessionId;
      const attachment = draftImages.get(win);
      const matchingAttachment = attachment && attachment.sessionId === id ? attachment : undefined;
      db.finish(input, matchingAttachment?.image);
      if (matchingAttachment) draftImages.delete(win);
    }), "archive");
    register("draft:read", id => db.readDraft(id));
    register("draft:save", (input, sender) => {
      const draft = db.saveDraft(input);
      for (const win of windows.values()) {
        if (win !== sender) win.webContents.send("draft:changed", draft);
      }
      return draft;
    });
    register("image:prepare", async (input, win) => {
      const { sessionId, bytes } = (input ?? {}) as { sessionId?: string; bytes?: unknown };
      if (typeof sessionId !== "string") throw new InputError("Select an active session.");
      const image = await prepareImage(bytes);
      draftImages.set(win, { sessionId, image });
      return { id: image.id, preview: "data:image/png;base64," + image.thumbnail.toString("base64") };
    });
    register("image:discard", (id, win) => {
      if (draftImages.get(win)?.image.id === id) draftImages.delete(win);
    });
    register("note:add", (note, win) => {
      const draft = draftImages.get(win);
      const fields = (note ?? {}) as { sessionId?: string; imageId?: string };
      db.addNote(note, draft && draft.sessionId === fields.sessionId ? draft.image : undefined);
      if (draft && fields.imageId === draft.image.id) draftImages.delete(win);
    }, "archive");
    register("note:late", note => db.addLateNote(note), "archive");
    register("note:edit", note => db.editNote(note), "archive");
    register("window:show", view => {
      if (view !== "archive" && view !== "panel" && view !== "mini") throw new InputError("Unknown window.");
      showWindow(view === "mini" ? "panel" : view, view === "mini");
    });
    register("window:is-mini", (_input, win) => win === windows.get("panel") && miniPanel);
    register("window:hide-panel", (_input, win) => {
      if (win !== windows.get("panel")) throw new InputError("Only the panel can hide itself.");
      return withPreparedEditors([win], "close", () => {
        if (!tray && !windows.has("archive")) win.minimize();
        else win.hide();
      });
    });
    const archive = showWindow("archive");
    installTray();
    const copy = db.upgradeCopyPath;
    if (copy) {
      archive.once("ready-to-show", () => {
        void dialog.showMessageBox(archive, {
          type: "info", title: "Session Tape", message: "Archive upgraded",
          detail: `A recovery copy containing your notes and edit history is saved here.\n\n${copy}\n\n` +
            "This file is unencrypted. After checking your upgraded archive, you can keep the copy or delete it.",
          buttons: ["OK"],
        });
      });
    }
    app.on("activate", () => showWindow("archive"));
  }).catch(error => {
    const reason = error instanceof Error ? error.message : String(error);
    dialog.showErrorBox("Could not open Session Tape", reason + "\n\n" +
      `Check free disk space and write access to the data folder, then retry.\n${app.getPath("userData")}\n\n` +
      "To access an existing archive after a failed upgrade, use the app version that last opened it successfully.");
    app.quit();
  });
  app.on("before-quit", event => {
    // Let the writer finish publishing or clean up its private file before exiting.
    if (savingBackup) { event.preventDefault(); windows.get("archive")?.focus(); return; }
    if (quitApproved || !windows.size) return;
    event.preventDefault();
    if (preparingQuit) return;
    preparingQuit = true;
    const open = [...windows.values()];
    void withPreparedEditors(open, "close", () => {
      if ([...windows.values()].some(win => !open.includes(win))) throw new InputError("A window opened. Try quitting again.");
      quitApproved = true;
      app.quit();
    }).catch(error => console.warn("Quit cancelled.", error.message))
      .finally(() => { preparingQuit = false; });
  });
  app.on("window-all-closed", () => app.quit());
  app.on("will-quit", () => {
    tray?.destroy();
    clearTimeout(breakTimeout);
    clearTimeout(wakeRetry);
    clearInterval(checkpointTimer);
    checkpoint("quit");
    store?.close();
  });
}
