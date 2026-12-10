import { BrowserWindow, session, type Session } from "electron";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { SessionReportSnapshot } from "./contracts";
import { InputError } from "./input-error";
import { saveReport, type ChooseReportDestination } from "./report-export";
import { readReportImage } from "./report-image";
import { renderPrintDocument } from "./report-print";
import type { Store } from "./store";

const scheme = "session-report";
const jobs = new Map<string, (path: string) => Response | Promise<Response>>();
let printSession: Session | undefined;

function getPrintSession(): Session {
  if (printSession) return printSession;
  const isolated = session.fromPartition("session-tape-report-print", { cache: false });
  isolated.setPermissionRequestHandler((_webContents, _permission, reply) => reply(false));
  isolated.setPermissionCheckHandler(() => false);
  isolated.webRequest.onBeforeRequest(({ url }, reply) => reply({ cancel: !url.startsWith(scheme + "://") }));
  isolated.protocol.handle(scheme, async request => {
    const url = new URL(request.url);
    const serve = jobs.get(url.hostname);
    return serve ? serve(url.pathname) : new Response(null, { status: 404 });
  });
  printSession = isolated;
  return isolated;
}

const resourcePolicy = "default-src 'none'; style-src 'self'; img-src 'self'; font-src 'self'; base-uri 'none'; form-action 'none'";

// Main-process API for the PDF save workflow. No archive preload, temporary files or remote resources.
export async function renderReportPdf(report: SessionReportSnapshot, includeImages: boolean, db: Pick<Store, "noteImage">): Promise<Buffer> {
  const { html, assets } = renderPrintDocument(report, includeImages);
  const attachments = new Map(report.attachments.map(image => [image.id, image]));
  const paths = new Map(assets.map(asset => ["/" + asset.path, attachments.get(asset.imageId)]));
  const job = randomUUID();
  const win = new BrowserWindow({ show: false, webPreferences: {
    session: getPrintSession(), sandbox: true, contextIsolation: true, nodeIntegration: false,
  } });
  const contents = win.webContents;
  let assetError: Error | undefined;
  try {
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
    contents.on("will-navigate", event => event.preventDefault());
    jobs.set(job, async path => {
      try {
        if (path === "/report.html") return new Response(html, { headers: {
          "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": resourcePolicy,
        } });
        if (path === "/report-print.css" || path === "/font.woff2") {
          const css = path === "/report-print.css";
          const bytes = await readFile(join(__dirname, "../ui", css ? "report-print.css" : "fonts/source-sans-3-latin.woff2"));
          return new Response(bytes, { headers: { "Content-Type": css ? "text/css" : "font/woff2" } });
        }
        if (paths.has(path)) {
          const image = readReportImage(db, paths.get(path));
          return new Response(Buffer.from(image.bytes), { headers: { "Content-Type": image.mime } });
        }
        return new Response(null, { status: 404 });
      } catch (error) {
        assetError = error instanceof Error ? error : new Error("Could not read a report resource.");
        return new Response(null, { status: 500 });
      }
    });

    async function print() {
      await win.loadURL(`${scheme}://${job}/report.html`);
      await contents.executeJavaScript(`(async () => {
        if (!document.styleSheets[0]?.cssRules.length) throw new Error("The report stylesheet could not be loaded.");
        const faces = await document.fonts.load('11pt "Source Sans 3"');
        if (!faces.length) throw new Error("The report font could not be loaded.");
        await Promise.all(Array.from(document.images, image => image.decode()));
        await document.fonts.ready;
      })()`);
      return contents.printToPDF({ preferCSSPageSize: true, printBackground: true, generateTaggedPDF: true });
    }
    const interrupted = new Promise<never>((_, reject) => {
      contents.once("render-process-gone", () => reject(new Error("The report window stopped before printing completed.")));
      win.once("closed", () => reject(new Error("The report window closed before printing completed.")));
    });
    return await Promise.race([interrupted, print()]);
  } catch (error) {
    throw assetError ?? error;
  } finally {
    jobs.delete(job);
    if (!win.isDestroyed()) win.destroy();
  }
}

export function exportReportPdf(db: Pick<Store, "reportSnapshot" | "noteImage">, input: unknown, chooseDestination: ChooseReportDestination) {
  return saveReport(db, input, ".pdf", chooseDestination, async (file, snapshot, includeImages) => {
    const pdf = await renderReportPdf(snapshot, includeImages, db);
    await file.writeFile(pdf);
    if (!pdf.length || (await file.stat()).size !== pdf.length) {
      throw new InputError("The complete PDF could not be written. Check free space and try again.");
    }
  });
}
