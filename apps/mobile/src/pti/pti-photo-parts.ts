import { File } from 'expo-file-system';
import { PTI_PHOTO_CAP, PTI_SUBMIT_MAX_BYTES, PTI_SUBMIT_PHOTO_MAX_BYTES } from '@billingclerk/shared/pti-evidence-limits';
import { ApiRequestError } from '@/lib/api-error';
import type { MultipartFilePart } from '@/lib/multipart-file';
import type { PtiQueuedPhoto } from './pti-store';

export function ptiPhotoMediaType(bytes: Uint8Array): 'image/jpeg' | 'image/png' | 'image/webp' | null {
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if ([137, 80, 78, 71, 13, 10, 26, 10].every((value, index) => bytes[index] === value)) return 'image/png';
  if (bytes[0] === 82 && bytes[1] === 73 && bytes[2] === 70 && bytes[3] === 70 &&
      bytes[8] === 87 && bytes[9] === 69 && bytes[10] === 66 && bytes[11] === 80) return 'image/webp';
  return null;
}

function preparationError(message: string): ApiRequestError {
  return new ApiRequestError(422, message, { reason: 'photo_preparation_required' });
}

type PhotoSource = { file: File; size: number; photo: PtiQueuedPhoto; index: number };

function unchangedSource(source: PhotoSource): void {
  if (!source.file.exists || source.file.size !== source.size) {
    throw preparationError('The saved photos changed during preparation. Reopen the inspection to try again.');
  }
}

function photoPart(source: PhotoSource, bytes: Uint8Array): MultipartFilePart {
  const type = ptiPhotoMediaType(bytes);
  if (!type) throw preparationError(`Photo ${source.index + 1} needs preparation before it can be sent. Reopen the inspection to try again.`);
  const extension = type === 'image/jpeg' ? 'jpg' : type === 'image/png' ? 'png' : 'webp';
  return { name: `${source.photo.id}.${extension}`, type, bytes: async () => bytes };
}

async function originalPart(source: PhotoSource): Promise<MultipartFilePart> {
  unchangedSource(source);
  const bytes = await source.file.bytes();
  if (bytes.byteLength !== source.size) {
    throw preparationError('The saved photos changed size. Reopen the inspection to prepare them again.');
  }
  unchangedSource(source);
  return photoPart(source, bytes);
}

/** Keep original bytes when they fit. Reserve small originals first, then share
 * the remaining allowance fairly among large photos. Every photo keeps its
 * position and identity; native preparation never rewrites a durable source. */
async function readPtiPhotoParts(
  photos: readonly PtiQueuedPhoto[], signatureUri: string | undefined, stringFieldsBytes: number
): Promise<MultipartFilePart[]> {
  if (photos.length > PTI_PHOTO_CAP) throw preparationError(`Keep at most ${PTI_PHOTO_CAP} photos. Reopen the inspection to remove extra photos.`);
  const signature = signatureUri ? new File(signatureUri) : null;
  const signatureSize = signature?.size ?? 0;
  if (signature && (!signature.exists || !Number.isSafeInteger(signatureSize) || signatureSize <= 0)) {
    throw preparationError('The saved signature could not be read. Reopen and sign this inspection again.');
  }
  if (!Number.isSafeInteger(stringFieldsBytes) || stringFieldsBytes < 0) throw preparationError('The inspection text could not be prepared.');
  // The text is measured as UTF-8 by transport. This separate reserve covers
  // multipart boundaries, file headers, filenames and serializer overhead.
  let remaining = PTI_SUBMIT_MAX_BYTES - signatureSize - 256 * 1024 - stringFieldsBytes;
  if (remaining <= 0) throw preparationError('The inspection text and signature are too large to send. Reopen the inspection to review them.');
  const sources = photos.map((photo, index): PhotoSource => {
    const file = new File(photo.localUri);
    const size = file.size;
    if (!file.exists || !Number.isSafeInteger(size) || size <= 0) {
      throw preparationError(`Photo ${index + 1} could not be read. Reopen the inspection to replace it.`);
    }
    return { file, size, photo, index };
  });
  // Stat the entire batch before loading bytes or invoking native decoding.
  const total = sources.reduce((sum, source) => sum + source.size, 0);
  if (total <= remaining && sources.every(({ size }) => size <= PTI_SUBMIT_PHOTO_MAX_BYTES)) {
    const originals: MultipartFilePart[] = [];
    for (const source of sources) originals.push(await originalPart(source));
    return originals;
  }

  const parts = new Map<number, MultipartFilePart>();
  let pending = sources;
  while (pending.length > 0) {
    const share = Math.min(PTI_SUBMIT_PHOTO_MAX_BYTES, Math.floor(remaining / pending.length));
    const small = pending.filter(({ size }) => size <= share);
    if (small.length === 0) break;
    for (const source of small) {
      parts.set(source.index, await originalPart(source));
      remaining -= source.size;
    }
    pending = pending.filter(({ size }) => size > share);
  }
  if (pending.length > 0) {
    const { preparePtiPhotoWithinBudget } = await import('./pti-photo-budget-native');
    for (const [index, source] of pending.entries()) {
      const quota = Math.min(PTI_SUBMIT_PHOTO_MAX_BYTES, Math.floor(remaining / (pending.length - index)));
      if (quota <= 0) throw preparationError('The photos cannot fit together at the supported image quality. Reopen the inspection to review them.');
      unchangedSource(source);
      // Large originals stay native: do not allocate their full byte buffers.
      const bytes = await preparePtiPhotoWithinBudget(source.photo.localUri, quota);
      unchangedSource(source);
      if (bytes.byteLength === 0 || bytes.byteLength > quota || ptiPhotoMediaType(bytes) !== 'image/jpeg') {
        throw preparationError('A prepared photo could not fit its upload allowance. Reopen the inspection to try again.');
      }
      parts.set(source.index, photoPart(source, bytes));
      remaining -= bytes.byteLength;
    }
  }
  return sources.map(({ index }) => {
    const part = parts.get(index);
    if (!part) throw preparationError('A saved photo was not prepared. Reopen the inspection to try again.');
    return part;
  });
}

export async function preparePtiPhotoParts(
  photos: readonly PtiQueuedPhoto[], signatureUri?: string, stringFieldsBytes = 0
): Promise<MultipartFilePart[]> {
  try { return await readPtiPhotoParts(photos, signatureUri, stringFieldsBytes); }
  catch (cause) {
    if (cause instanceof ApiRequestError) throw cause;
    throw preparationError('Saved evidence could not be prepared. Reopen the inspection to fix or replace the affected photos.');
  }
}
