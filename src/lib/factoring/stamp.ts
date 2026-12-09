import "server-only";

import { captureError } from "@/lib/observe";
import {
  getDocumentStream,
  isOrgNamespacedKey,
  isStorageConfigured,
} from "@/lib/storage";
import {
  FACTOR_STAMP_MAX_BYTES,
  FACTOR_STAMP_TYPES,
} from "@/lib/factoring/factor-vocabulary";

export function factorStampDatePrefix(orgId: string, now: Date): string {
  return `factors/${orgId}/${now.getUTCFullYear()}/${String(
    now.getUTCMonth() + 1,
  ).padStart(2, "0")}`;
}

export function factorStampFilename(contentType: string): string | null {
  if (contentType === "image/png") return "noa-stamp.png";
  if (contentType === "image/jpeg") return "noa-stamp.jpg";
  return null;
}

export function factorStampMimeFromKey(key: string): (typeof FACTOR_STAMP_TYPES)[number] | null {
  if (key.endsWith("-noa-stamp.png")) return "image/png";
  if (key.endsWith("-noa-stamp.jpg")) return "image/jpeg";
  return null;
}

export function isFactorStampKey(key: string | null | undefined, orgId: string): boolean {
  return isOrgNamespacedKey(key, orgId, "factors") && Boolean(key && factorStampMimeFromKey(key));
}

function pngDimensions(bytes: Buffer): { width: number; height: number } | null {
  const magic = "89504e470d0a1a0a";
  if (bytes.length < 24 || bytes.subarray(0, 8).toString("hex") !== magic) return null;
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

function jpegDimensions(bytes: Buffer): { width: number; height: number } | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  const sof = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);
  let offset = 2;
  while (offset + 3 < bytes.length) {
    if (bytes[offset] !== 0xff) return null;
    while (offset < bytes.length && bytes[offset] === 0xff) offset += 1;
    const marker = bytes[offset];
    offset += 1;
    if (marker === 0xd9 || marker === 0xda) break;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (offset + 1 >= bytes.length) return null;
    const length = bytes.readUInt16BE(offset);
    if (length < 2 || offset + length > bytes.length) return null;
    if (sof.has(marker)) {
      if (length < 7) return null;
      return {
        height: bytes.readUInt16BE(offset + 3),
        width: bytes.readUInt16BE(offset + 5),
      };
    }
    offset += length;
  }
  return null;
}

/** Validate actual image bytes and a conservative decoded-size ceiling before
 * R2. MIME labels are client-controlled; trusting one could make every invoice
 * PDF fail later on malformed or decompression-bomb content. */
export function factorStampValidationError(
  bytes: Buffer,
  contentType: string,
): string | null {
  const dimensions = contentType === "image/png"
    ? pngDimensions(bytes)
    : contentType === "image/jpeg"
      ? jpegDimensions(bytes)
      : null;
  if (!dimensions) return "NOA stamp bytes do not match the declared PNG/JPEG type";
  const { width, height } = dimensions;
  if (
    width < 1 ||
    height < 1 ||
    width > 4096 ||
    height > 4096 ||
    width * height > 8_000_000
  ) {
    return "NOA stamp dimensions are too large";
  }
  return null;
}

async function readBounded(key: string): Promise<Buffer> {
  const stream = await getDocumentStream(key);
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of stream) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
    total += bytes.length;
    if (total > FACTOR_STAMP_MAX_BYTES) {
      stream.destroy();
      throw new Error("Factor NOA stamp exceeds the 2MB read bound");
    }
    chunks.push(bytes);
  }
  return Buffer.concat(chunks, total);
}

/** Resolve a tenant-owned stamp into document content, never a storage key or
 * presigned URL. A missing/broken stamp degrades to the mandatory text NOA so
 * an R2 incident cannot silently restore the carrier's remit-to instructions. */
export async function readFactorStampDataUri(
  orgId: string,
  key: string | null,
): Promise<string | null> {
  if (!key) return null;
  if (!isFactorStampKey(key, orgId)) {
    captureError(new Error("Factor NOA stamp key outside org namespace or invalid type"), {
      scope: "factoring.stamp.namespace",
      extra: { orgId },
    });
    return null;
  }
  if (!isStorageConfigured()) return null;
  const mime = factorStampMimeFromKey(key);
  if (!mime) return null;
  try {
    const bytes = await readBounded(key);
    return `data:${mime};base64,${bytes.toString("base64")}`;
  } catch (error) {
    captureError(error, { scope: "factoring.stamp.read", extra: { orgId } });
    return null;
  }
}
