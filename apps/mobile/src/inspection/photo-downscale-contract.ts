/**
 * Pure resize/threshold MATH for the native upload downscale (§ photo
 * uploads never landed in prod).
 *
 * CONFIRMED PROD DEFECT this whole slice exists to fix: Vercel's platform
 * rejects request bodies over ~4.5MB with a 413 BEFORE the handler runs. The
 * native camera writes full-resolution JPEGs — commonly 8-12MB on a modern
 * iPhone — with no downscale, so inspection photos have NEVER landed in
 * prod: 0 rows, ever. The web capture page already re-encodes client-side via
 * canvas (max edge 1920, JPEG q0.8 — see `src/components/inspect/photo-section.tsx`
 * at the repo root); the constants below mirror that exact budget so a photo
 * shot on an iPhone and one uploaded from a browser land at the same size.
 *
 * ZERO NATIVE IMPORTS, on purpose. `photo-downscale.ts` (the sibling module
 * that actually calls `expo-image-manipulator`) cannot be imported by
 * anything `apps/mobile`'s vitest suite loads: it runs with
 * `environment: 'node'` and collects every `src/**\/*.test.ts`, and
 * `expo-image-manipulator` calls `requireNativeModule` at import time, which
 * has no native host to bind to under plain Node. Splitting the decision
 * logic out — mirroring `stop-workspace-contract.ts` — is what lets THIS
 * math stay covered by a real test while the native module stays untested
 * (screens/components and the provider layer are the only legal importers of
 * that one; see the comment at the top of `photo-downscale.ts`).
 */

/** The web capture page's budget, restated here so native matches it. */
export const UPLOAD_MAX_EDGE_PX = 1920;
export const UPLOAD_JPEG_COMPRESS = 0.8;

/**
 * The target width to hand `ImageManipulatorContext.resize({ width })` for an
 * image whose current pixel size is `width` x `height`, or `null` when no
 * resize is needed.
 *
 * `null` covers BOTH "already inside the budget" and "the driver's phone
 * shot something smaller than 1920 on its long edge" — either way the image
 * must not be upscaled, so the caller skips the resize action entirely and
 * only re-encodes.
 *
 * Only `width` is returned (never `height`) because the manipulator's own
 * `resize({ width })` derives the other dimension itself while preserving
 * aspect ratio — true regardless of whether the image is landscape or
 * portrait, since this solves for whichever edge is actually the long one.
 */
export function targetResizeWidth(
  width: number,
  height: number,
  maxEdge: number = UPLOAD_MAX_EDGE_PX
): number | null {
  const longestEdge = Math.max(width, height);
  if (longestEdge <= maxEdge) return null;
  const scale = maxEdge / longestEdge;
  return Math.max(1, Math.round(width * scale));
}

/**
 * Whether an already-queued file is over the upload budget and worth healing
 * via `reencodeOversizedToSibling`. A plain `>` — a file sitting exactly at
 * the threshold already fits.
 */
export function exceedsUploadThreshold(bytes: number, thresholdBytes: number): boolean {
  return bytes > thresholdBytes;
}
