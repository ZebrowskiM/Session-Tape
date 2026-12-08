import { createHash } from "node:crypto";
import type { ReportAttachment } from "./contracts";
import { InputError } from "./input-error";
import type { Store } from "./store";

export function readReportImage(db: Pick<Store, "noteImage">, expected: ReportAttachment | undefined) {
  const image = expected && db.noteImage(expected.id, false);
  if (!expected || !image || image.mime !== expected.mime || image.bytes.length !== expected.byteLength ||
      createHash("sha256").update(image.bytes).digest("hex") !== expected.sha256) {
    throw new InputError("An image changed or is unavailable. Export the session again.");
  }
  return image;
}
