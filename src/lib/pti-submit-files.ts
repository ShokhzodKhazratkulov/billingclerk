import "server-only";
import sharp from "sharp";
import type { PtiSubmitPhotoManifest } from "@/lib/pti-submit-evidence";
import { PTI_SUBMIT_MAX_BYTES, PTI_SUBMIT_PHOTO_MAX_BYTES } from "@/lib/pti-evidence-limits";

export class PtiMultipartError extends Error {
  constructor(public readonly reason: "request_too_large" | "invalid_input", message: string) {
    super(message);
  }
}

/** Count the actual stream, not only attacker-controlled Content-Length. */
export async function readPtiSubmitForm(request: Request): Promise<FormData> {
  const length = Number(request.headers.get("content-length"));
  if (length > PTI_SUBMIT_MAX_BYTES) throw new PtiMultipartError("request_too_large", "Inspection files exceed 4MB. Use smaller photos.");
  const reader = request.body?.getReader();
  if (!reader) throw new PtiMultipartError("invalid_input", "A multipart inspection is required.");
  let size = 0;
  const chunks: Uint8Array[] = [];
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > PTI_SUBMIT_MAX_BYTES) {
        await reader.cancel();
        throw new PtiMultipartError("request_too_large", "Inspection files exceed 4MB. Use smaller photos.");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  try {
    return await new Response(Buffer.concat(chunks), { headers: request.headers }).formData();
  } catch {
    throw new PtiMultipartError("invalid_input", "The inspection multipart body is malformed.");
  }
}

export function ptiImageTypeMatches(bytes: Uint8Array, mime: string): boolean {
  const buffer = Buffer.from(bytes);
  if (mime === "image/png") return buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  if (mime === "image/jpeg") return buffer.length >= 3 && buffer[0] === 255 && buffer[1] === 216 && buffer[2] === 255;
  if (mime === "image/webp") return buffer.length >= 12 && buffer.toString("ascii", 0, 4) === "RIFF" && buffer.toString("ascii", 8, 12) === "WEBP";
  return false;
}

/** Decode sequentially into a tiny output, bounded before decompression. */
export async function isDecodablePtiImage(bytes: Buffer, mime: string): Promise<boolean> {
  if (!ptiImageTypeMatches(bytes, mime)) return false;
  try {
    await sharp(bytes, { limitInputPixels: 40_000_000, sequentialRead: true, failOn: "warning" })
      .resize(1, 1, { fit: "inside", withoutEnlargement: true }).raw().toBuffer();
    return true;
  } catch {
    return false;
  }
}

export type PtiValidatedPhotoFile = PtiSubmitPhotoManifest & { bytes: Buffer; contentType: string; filename: string };

export async function readPtiSubmitPhotos(
  form: FormData,
  manifest: readonly PtiSubmitPhotoManifest[],
): Promise<{ ok: true; photos: PtiValidatedPhotoFile[] } | { ok: false; issues: string[] }> {
  const expected = new Set(["signature", ...manifest.map((photo) => photo.fileField)]);
  for (const [name, value] of form.entries()) {
    if (value instanceof File && !expected.has(name)) return { ok: false, issues: [`Unexpected photo file: ${name}.`] };
  }
  const photos: PtiValidatedPhotoFile[] = [];
  for (const photo of manifest) {
    const parts = form.getAll(photo.fileField);
    const file = parts[0];
    if (parts.length !== 1 || !(file instanceof File) || !file.size) return { ok: false, issues: [`Photo file missing or duplicated: ${photo.fileField}.`] };
    if (file.size > PTI_SUBMIT_PHOTO_MAX_BYTES) return { ok: false, issues: ["Each photo must be at most 10MB."] };
    const bytes = Buffer.from(await file.arrayBuffer());
    if (!await isDecodablePtiImage(bytes, file.type)) return { ok: false, issues: ["Photos must be readable JPEG, PNG, or WebP images, at most 40 megapixels."] };
    const extension = file.type === "image/jpeg" ? "jpg" : file.type === "image/png" ? "png" : "webp";
    photos.push({ ...photo, bytes, contentType: file.type, filename: `pti-evidence.${extension}` });
  }
  return { ok: true, photos };
}
