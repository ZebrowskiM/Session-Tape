import { createHash, randomUUID } from "node:crypto";
import sharp from "sharp";
import { InputError } from "./input-error";

export const maxImageBytes = 20 * 1024 * 1024;
export const maxImagePixels = 32_000_000;
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

export interface PreparedImage {
  id: string;
  mime: string;
  width: number;
  height: number;
  sha256: string;
  bytes: Buffer;
  thumbnail: Buffer;
}

export async function prepareImage(input: unknown): Promise<PreparedImage> {
  if (!(input instanceof Uint8Array) || !input.byteLength || input.byteLength > maxImageBytes) {
    throw new InputError("Choose a PNG or JPEG up to 20 MiB.");
  }
  const bytes = Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  const png = bytes.subarray(0, 8).equals(pngSignature);
  if (!png && !(bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)) {
    throw new InputError("Only PNG and JPEG images are supported.");
  }
  try {
    const decoder = sharp(bytes, { limitInputPixels: maxImagePixels, failOn: "warning" });
    const meta = await decoder.metadata();
    if (meta.width * meta.height > maxImagePixels) throw new InputError("Choose an image up to 32 megapixels.");
    // Re-encode pixels in display orientation. The encoder drops source metadata by default.
    const oriented = decoder.autoOrient();
    const { data, info } = await (png ? oriented.png() : oriented.jpeg({ quality: 95 }))
      .toBuffer({ resolveWithObject: true });
    if (data.length > maxImageBytes) throw new InputError("The processed image exceeds 20 MiB. Choose a smaller crop.");
    const thumbnail = await sharp(data).resize({ width: 400, height: 220, fit: "inside", withoutEnlargement: true }).png().toBuffer();
    return { id: randomUUID(), mime: png ? "image/png" : "image/jpeg", width: info.width, height: info.height,
      sha256: createHash("sha256").update(data).digest("hex"), bytes: data, thumbnail };
  } catch (error) {
    if (error instanceof InputError) throw error;
    throw new InputError("Could not read the image. Choose a valid PNG or JPEG up to 32 megapixels.");
  }
}
