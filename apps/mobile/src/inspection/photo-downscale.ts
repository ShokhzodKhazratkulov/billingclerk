/**
 * Native photo downscale/re-encode before upload.
 *
 * CONFIRMED PROD DEFECT this module exists to fix: Vercel's platform rejects
 * request bodies over ~4.5MB with a 413 BEFORE the handler runs. The native
 * camera writes full-resolution JPEGs — commonly 8-12MB on a modern iPhone —
 * with no downscale, so inspection photos have NEVER landed in prod: 0 rows,
 * ever. The web capture page already re-encodes client-side via canvas (max
 * edge 1920, JPEG q0.8 — see `src/components/inspect/photo-section.tsx` at
 * the repo root); `photo-downscale-contract.ts` mirrors that exact budget so
 * this module can apply it here.
 *
 * DO NOT IMPORT THIS FROM repository.ts / sync.ts / sync-contract.ts /
 * store.ts, `condition-repository.ts`, `command-repository.ts`,
 * `closeout-repository.ts`, or anything else those pull in — or from
 * `apps/mobile/src/pti/pti-repository.ts` / `pti-store.ts` / `pti-sync.ts`.
 * `apps/mobile` runs vitest with `environment: 'node'` and collects every
 * `src/**\/*.test.ts`; `expo-image-manipulator` calls `requireNativeModule`
 * at import time, which has no native host to bind to under plain Node, so
 * importing this module (even transitively) from anything the test suite
 * loads explodes the whole suite. Only screens/components and the (untested)
 * provider layer may import this file. Resize/threshold MATH lives in the
 * zero-native-import `photo-downscale-contract.ts` sibling, which IS covered
 * by a real node test.
 */
import { File } from 'expo-file-system';
import {
  ImageManipulator,
  SaveFormat,
  type ImageRef,
  type ImageResult,
} from 'expo-image-manipulator';
import {
  exceedsUploadThreshold,
  targetResizeWidth,
  UPLOAD_JPEG_COMPRESS,
} from './photo-downscale-contract';

/**
 * Decode `uri` once, resize it down to the upload budget when its long edge
 * exceeds `UPLOAD_MAX_EDGE_PX` (never upscales — see `targetResizeWidth`),
 * and always re-encode as JPEG at `UPLOAD_JPEG_COMPRESS`. Returns the
 * manipulator's own `ImageResult`, whose `uri` is a NEW file under the
 * manipulator's cache directory — distinct from the source `uri`.
 *
 * Left un-exported: both public functions below need different failure
 * behavior (fall back to the original uri vs. leave a queued file
 * untouched), so each owns its own try/catch around this shared step.
 */
async function manipulateForUpload(uri: string): Promise<ImageResult> {
  const context = ImageManipulator.manipulate(uri);
  let image: ImageRef = await context.renderAsync();
  context.release();
  try {
    const targetWidth = targetResizeWidth(image.width, image.height);
    if (targetWidth !== null) {
      const resizeContext = ImageManipulator.manipulate(image);
      // try/finally, not a straight-line release: `renderAsync` is the call
      // that actually decodes at the new size and so is the one that throws
      // (OOM on an older phone with an 8-12MB source). A leaked native context
      // holds its bitmap until the process dies, and the heal below walks a
      // whole vehicle's photos in one loop — eight leaks is how a recoverable
      // failure becomes a crash on launch.
      let resized: ImageRef;
      try {
        resizeContext.resize({ width: targetWidth });
        resized = await resizeContext.renderAsync();
      } finally {
        resizeContext.release();
      }
      // Only after the resize survived: on a throw `image` is still the source
      // ref and the outer finally is what releases it.
      image.release();
      image = resized;
    }
    return await image.saveAsync({
      format: SaveFormat.JPEG,
      compress: UPLOAD_JPEG_COMPRESS,
    });
  } finally {
    image.release();
  }
}

/**
 * Resize + re-encode a freshly captured/picked photo BEFORE it is handed to
 * `enqueuePhoto` / `enqueuePtiPhoto`, so the durable copy, digest and byte
 * count the sync loop later uploads already reflect what actually leaves the
 * device.
 *
 * On ANY manipulator failure this falls back to the ORIGINAL `uri` — a
 * failed downscale must never lose the driver's shot. The caller still gets
 * a usable uri either way; `reencodeOversizedToSibling` is the backstop for
 * the case where that original uri turns out to be over budget after all
 * (e.g. this call ran before the fix shipped, or failed silently here).
 */
/** Explicit retry for saved PTI evidence. Throws on failure and leaves the
 * original file untouched; the caller commits a new durable sibling. */
export async function reencodePhotoForUpload(uri: string): Promise<string> {
  return (await manipulateForUpload(uri)).uri;
}

export async function downscaleForUpload(uri: string): Promise<string> {
  try {
    const result = await manipulateForUpload(uri);
    return result.uri;
  } catch (cause) {
    console.warn(
      '[photo-downscale] downscaleForUpload failed, using original photo',
      cause
    );
    return uri;
  }
}

/**
 * What a heal attempt actually found, as four outcomes the caller can tell
 * apart. It is a discriminated union rather than `number | null` because the
 * caller's decision differs per outcome and collapsing them is a defect: the
 * heal's requeue burns an exactly-once `refusalResumedAt` token, and spending
 * that token on a re-encode that FAILED leaves the vehicle permanently
 * unsignable under the very build that advertises the fix.
 */
export type OversizedHealResult =
  /** A new sibling file holds the downscaled bytes; the original is untouched
   *  and still on disk. */
  | { outcome: 'reencoded'; uri: string; bytes: number }
  /** The file as stored is already sendable — nothing was written. */
  | { outcome: 'under-threshold'; bytes: number }
  /** No file at that uri. Nothing to heal, and nothing this module can do. */
  | { outcome: 'missing' }
  /** The manipulator (or the copy) threw. The original is untouched. */
  | { outcome: 'failed' };

/**
 * Heal an ALREADY-QUEUED file that predates this fix (or whose downscale
 * silently fell back to the original above), by writing the re-encode to a NEW
 * SIBLING FILE and never touching the original.
 *
 * THIS FUNCTION MUST NOT MUTATE `fileUri`, and the reason is the whole point of
 * the module. The durable copy under `inspection-evidence/` is the driver's
 * ONLY copy of legal inspection evidence: it is not re-derivable, the camera's
 * temp is long gone, and the server has never seen it. `expo-file-system`'s
 * `copy(to, { overwrite: true })` is delete-then-copy, NOT atomic — verified in
 * the shipped Swift source — so an in-place heal has two lethal kill windows.
 * Killed after the delete, the photo is gone forever (the record still points
 * at a path with no file, the upload takes a local 422, and the driver has no
 * lever). Killed mid-copy, a TRUNCATED JPEG lands on a legal record, and the
 * server does not validate JPEG structure. A sibling write has neither window:
 * a crash at any instant leaves the original whole, the command still blocked
 * with `refusalResumedAt === null`, and the next launch simply retries.
 *
 * The sibling lands in the ORIGINAL'S OWN DIRECTORY on purpose.
 * `normalizeSession` (store.ts) rebases every stored `localUri` by finding the
 * `inspection-evidence/` marker and re-rooting the remainder on the CURRENT
 * container's document dir — iOS moves that container across app updates. A
 * sibling of a file already under `inspection-evidence/` carries the marker
 * too, so it survives the same rebase; a file written to the cache dir would
 * not, and would read back as an unrebased path into a dead container.
 *
 * The `-healed` suffix is APPENDED to the stem, so the derived name can never
 * equal the original's — the no-mutation invariant holds by construction rather
 * than by a check.
 */
export async function reencodeOversizedToSibling(
  fileUri: string,
  thresholdBytes: number
): Promise<OversizedHealResult> {
  let sibling: File;
  try {
    const original = new File(fileUri);
    if (!original.exists) return { outcome: 'missing' };
    const size = original.size;
    if (!exceedsUploadThreshold(size, thresholdBytes)) {
      return { outcome: 'under-threshold', bytes: size };
    }
    sibling = new File(original.parentDirectory, healedSiblingName(original));
  } catch (cause) {
    console.warn(
      '[photo-downscale] reencodeOversizedToSibling could not read the queued file',
      cause
    );
    return { outcome: 'failed' };
  }

  try {
    const result = await manipulateForUpload(fileUri);
    const temp = new File(result.uri);
    try {
      // `overwrite` targets the SIBLING, never the original — an orphan sibling
      // left by a crashed earlier pass is disk churn, not evidence.
      await temp.copy(sibling, { overwrite: true });
    } finally {
      if (temp.exists) temp.delete();
    }
    return { outcome: 'reencoded', uri: sibling.uri, bytes: sibling.size };
  } catch (cause) {
    console.warn(
      '[photo-downscale] reencodeOversizedToSibling failed, original untouched',
      cause
    );
    return { outcome: 'failed' };
  }
}

/** `photo-1.jpg` → `photo-1-healed.jpg`. Always `.jpg`, because
 *  `manipulateForUpload` always saves JPEG regardless of the source format. */
function healedSiblingName(original: File): string {
  const name = original.name;
  const extension = original.extension;
  const stem = extension && name.endsWith(extension)
    ? name.slice(0, name.length - extension.length)
    : name;
  return `${stem}-healed.jpg`;
}
