import { BrowserWindow, MessageChannelMain } from "electron";
import { InputError } from "./input-error";

// Each renderer gets a private reply port. Keep the editors held until every
// reply arrives and the main-process action completes, including failure paths.
export async function withPreparedEditors<T>(windows: BrowserWindow[], reason: "close" | "finish", action: () => T): Promise<T> {
  const ports: Electron.MessagePortMain[] = [];
  try {
    await Promise.all(windows.map(win => new Promise<void>((resolve, reject) => {
      if (win.isDestroyed() || win.webContents.isCrashed()) { resolve(); return; }
      const { port1, port2 } = new MessageChannelMain();
      ports.push(port1);
      const timeout = setTimeout(() => reject(new InputError("The editor did not respond. Try again.")), 10000);
      port1.once("close", () => {
        clearTimeout(timeout);
        reject(new InputError("The editor closed before confirming its draft."));
      });
      port1.once("message", ({ data }) => {
        clearTimeout(timeout);
        if (data === true) resolve();
        else {
          if (!win.isDestroyed()) {
            if (win.isMinimized()) win.restore();
            win.show();
            win.focus();
          }
          reject(new InputError("Check the draft in the open editor and try again."));
        }
      });
      port1.start();
      win.webContents.postMessage("draft:prepare", reason, [port2]);
    })));
    return action();
  } finally {
    for (const port of ports) port.close();
  }
}
