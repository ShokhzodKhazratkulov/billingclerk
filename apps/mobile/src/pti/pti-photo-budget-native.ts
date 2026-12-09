import { File, Paths } from 'expo-file-system';
import { ImageManipulator, SaveFormat, type ImageRef } from 'expo-image-manipulator';
import { targetResizeWidth } from '@/inspection/photo-downscale-contract';

// Keep the selected detail floor. More aggressive reduction needs a physical
// inspection-photo review before it can become a shipping candidate.
const CANDIDATES = [
  { maxEdge: 1920, quality: 0.8 },
  { maxEdge: 1600, quality: 0.72 },
  { maxEdge: 1280, quality: 0.65 },
  { maxEdge: 960, quality: 0.6 },
] as const;

async function decodeOriginal(uri: string): Promise<ImageRef> {
  const context = ImageManipulator.manipulate(uri);
  try {
    return await context.renderAsync();
  } finally {
    context.release();
  }
}

async function resizeOriginal(original: ImageRef, maxEdge: number): Promise<ImageRef> {
  const width = targetResizeWidth(original.width, original.height, maxEdge);
  if (width === null) return original;
  const context = ImageManipulator.manipulate(original);
  try {
    context.resize({ width });
    return await context.renderAsync();
  } finally {
    context.release();
  }
}

/** Returns cached bytes, never a URI that cleanup could invalidate. */
async function readCandidate(uri: string, originalUri: string, maxBytes: number): Promise<Uint8Array | null> {
  const file = new File(uri);
  const original = new File(originalUri);
  const cachePrefix = `${Paths.cache.uri.replace(/\/$/, '')}/`;
  if (file.uri === original.uri || !file.uri.startsWith(cachePrefix)) {
    throw new Error('Photo preparation did not create a separate cache file. The original was kept.');
  }
  try {
    if (!file.exists || !Number.isSafeInteger(file.size) || file.size <= 0) {
      throw new Error('The prepared photo could not be read.');
    }
    // Do not allocate a large byte buffer for an already oversized candidate.
    if (file.size > maxBytes) return null;
    const bytes = await file.bytes();
    if (bytes.byteLength > maxBytes) return null;
    if (bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) {
      throw new Error('Photo preparation did not produce a JPEG.');
    }
    return bytes;
  } finally {
    try {
      if (file.exists) file.delete();
    } catch (cause) {
      // Valid bytes are already in memory. Cache housekeeping must not turn a
      // prepared photo into a refusal, and originals are never cleanup targets.
      console.warn('[pti-photo-budget] Temporary photo could not be removed.', cause);
    }
  }
}

/**
 * Native-only, dynamically imported by initial-submit preparation when needed.
 * Decode once; derive every candidate from that original, avoiding cumulative
 * JPEG damage. Nothing rewrites, deletes or changes the durable source file.
 */
export async function preparePtiPhotoWithinBudget(uri: string, maxBytes: number): Promise<Uint8Array> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) {
    throw new Error('The photo upload allowance must be a positive whole number of bytes.');
  }
  const original = await decodeOriginal(uri);
  try {
    if (!Number.isSafeInteger(original.width) || !Number.isSafeInteger(original.height)
      || original.width <= 0 || original.height <= 0) {
      throw new Error('The original photo dimensions could not be read.');
    }
    for (const { maxEdge, quality } of CANDIDATES) {
      const candidate = await resizeOriginal(original, maxEdge);
      try {
        const result = await candidate.saveAsync({ format: SaveFormat.JPEG, compress: quality });
        const bytes = await readCandidate(result.uri, uri, maxBytes);
        if (bytes) return bytes;
      } finally {
        if (candidate !== original) candidate.release();
      }
    }
    throw new Error('The photo could not fit its upload allowance at the supported image quality.');
  } finally {
    original.release();
  }
}
