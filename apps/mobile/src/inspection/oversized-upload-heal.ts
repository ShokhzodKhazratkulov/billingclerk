/**
 * The one-shot 413 recovery, orchestrated.
 *
 * Three steps, and each lives in the layer that can actually hold it:
 *
 *  1. LIST the wedged commands — `oversized-upload-recovery.ts`, the store
 *     half, zero native imports, covered by a real node test.
 *  2. RE-ENCODE each durable file into a SIBLING file — `photo-downscale.ts`,
 *     which calls `expo-image-manipulator`. Never over the original: that file
 *     is the driver's only copy of legal evidence.
 *  3. REQUEUE each command at the new address — the store half again.
 *
 * This module is step 2's glue and therefore inherits its import ban. DO NOT
 * IMPORT IT from `repository.ts` / `sync.ts` / `sync-contract.ts` / `store.ts` /
 * `command-repository.ts` / `condition-repository.ts` / `closeout-repository.ts`
 * or anything they pull in: `apps/mobile` runs vitest with
 * `environment: 'node'` and collects every `src/**\/*.test.ts`, and
 * `expo-image-manipulator` calls `requireNativeModule` at import time, which has
 * no native host to bind to under plain Node. Its only PRODUCTION importer is
 * `providers/sync-recoveries.ts`, which the provider calls and no test loads.
 *
 * `oversized-upload-heal.test.ts` is the one deliberate exception and it does
 * not weaken the ban: it replaces `./photo-downscale` with a factory mock, so
 * the native module is never evaluated. That test exists because the branch
 * decision below — which outcome may spend the exactly-once `refusalResumedAt`
 * marker — is the part with a device-fatal failure mode, and it lives here
 * rather than in the store half. Add a native import to this module and that
 * suite fails loudly, which is the right direction.
 */
import { File } from 'expo-file-system';
import { reencodeOversizedToSibling } from './photo-downscale';
import {
  listOversizedBlockedEvidenceUploads,
  OVERSIZED_UPLOAD_HEAL_THRESHOLD_BYTES,
  requeueOversizedEvidenceUpload,
  type ReencodedEvidenceFacts,
} from './oversized-upload-recovery';

/**
 * The healed file's new digest, or null when it cannot be read back.
 *
 * Recomputed HERE because this is the layer that may touch `File` at all — the
 * store layer that owns the record cannot, and that asymmetry is the whole
 * reason the requeue takes the facts as an argument instead of measuring them.
 * A read that throws yields null, which `normalizeSession` already documents as
 * the safe value: a null digest simply never matches a future capture, so the
 * failure direction is "a duplicate goes undetected", never "a good photo is
 * rejected".
 */
function digestOf(fileUri: string): string | null {
  try {
    return new File(fileUri).md5;
  } catch {
    return null;
  }
}

/**
 * Uris whose re-encode already failed (or whose file is gone) in THIS process.
 *
 * The durable `refusalResumedAt` marker is deliberately NOT stamped for those
 * two outcomes — see `requeueOversizedEvidenceUpload` — so nothing durable
 * stops the loop below from retrying them. That is the point: the token is
 * preserved for a future build that ships a retire path, or simply for a
 * launch where the manipulator has the memory it needs. But the heal now runs
 * on EVERY sync pass rather than once per process, and a device whose
 * manipulator reliably OOMs would otherwise re-decode a full-resolution JPEG
 * on every foreground, every network flip and every retry tick. This set
 * bounds it to one attempt per uri per LAUNCH. It costs no radio — nothing on
 * this path is uploaded — and it is intentionally process-lifetime, so
 * relaunching the app is the driver's own retry.
 *
 * `missing` is folded in here too, and that wedge is honestly pre-existing:
 * a command whose file is gone cannot be healed by any client-side means, and
 * requeueing it only trades a 413 for a local 422. Retiring it needs a durable
 * retire path this slice does not add.
 */
const failedHealUris = new Set<string>();

/**
 * Stamped blocked-413 commands already given their second chance THIS launch.
 *
 * A spent `refusalResumedAt` token with a small file is the "single bounded
 * probe" that re-blocked — the original design left it dead forever, which is
 * how an install that healed, retried and took one more edge reset ended with
 * every photo permanently FAILED under the very build that shipped the fix.
 * The revive below re-queues it, but at most once per launch: if a small file
 * genuinely keeps taking 413s, the cost is one bounded upload per app start,
 * and relaunching stays the driver's own retry — same contract as
 * `failedHealUris` above.
 */
const revivedStampedCommandIds = new Set<string>();

/** The heal in flight, if any. See `healOversizedEvidenceUploads`. */
let activeHeal: Promise<number> | null = null;

/**
 * Re-encode and revive every `upload-evidence` command a 413 already killed.
 *
 * SINGLE-FLIGHT, and this is a correctness guard rather than an optimisation.
 * `runOneShotRecoveries` no longer awaits this — it kicks it off on EVERY sync
 * pass, and passes fire on mount, on foreground, on network flips and on retry
 * ticks. Two of them seconds apart (a driver foregrounding while the launch
 * pass is still decoding) would otherwise run two loops over the SAME wedged
 * list, both re-encoding the same original and both writing the same derived
 * sibling path. `temp.copy(sibling, { overwrite: true })` is delete-then-copy,
 * so once loop A has copied and requeued — the store now ADDRESSING that
 * sibling — loop B's copy deletes and rewrites the committed address, and a
 * kill mid-write leaves a truncated JPEG at a path the store already trusts.
 * That is precisely the P1 truncation window the sibling write exists to
 * close, reintroduced one level down. The sibling write is only safe while
 * exactly one writer targets it.
 *
 * Joining is also the honest semantics, not just the safe one: a second caller
 * has nothing different to heal — same store, same list — so returning the run
 * already in flight answers its question exactly. Same coalesce-and-join shape
 * as `syncInspectionSession`'s `activeRuns` map (sync.ts:78, 319-330): a
 * non-async wrapper so the check and the assignment cannot be split by an
 * await, and `.finally` clearing the slot on both settle paths.
 */
export function healOversizedEvidenceUploads(): Promise<number> {
  if (activeHeal) return activeHeal;
  const run = runHeal().finally(() => {
    activeHeal = null;
  });
  activeHeal = run;
  return run;
}

/**
 * The loop itself.
 *
 * Returns how many commands were requeued. Sequential rather than parallel on
 * purpose: each iteration decodes a full-resolution JPEG into memory, and a
 * vehicle can carry eight of them — doing that concurrently on an older phone
 * is how a recovery pass becomes a crash on launch.
 *
 * The requeue runs ONLY on a verified outcome. A failed or missing re-encode
 * does not requeue and does not stamp, because the stamp is exactly-once and
 * spending it on a failure leaves the vehicle unsignable forever.
 */
async function runHeal(): Promise<number> {
  const wedged = await listOversizedBlockedEvidenceUploads();
  let healed = 0;
  for (const item of wedged) {
    if (failedHealUris.has(item.localUri)) continue;

    // A spent token means the re-encode already ran; the only help left is the
    // once-per-launch revive of a file that MEASURES small, and it must not
    // pay a full JPEG decode to find that out — a size probe answers it.
    if (item.stamped) {
      if (revivedStampedCommandIds.has(item.commandId)) continue;
      revivedStampedCommandIds.add(item.commandId);
      const bytes = sizeOf(item.localUri);
      if (bytes === null || bytes > OVERSIZED_UPLOAD_HEAL_THRESHOLD_BYTES) {
        continue;
      }
      if (
        await requeueOversizedEvidenceUpload(item.commandId, null, {
          allowStamped: true,
        })
      ) {
        healed += 1;
      }
      continue;
    }

    const result = await reencodeOversizedToSibling(
      item.localUri,
      OVERSIZED_UPLOAD_HEAL_THRESHOLD_BYTES
    );
    if (result.outcome === 'missing' || result.outcome === 'failed') {
      failedHealUris.add(item.localUri);
      continue;
    }
    // A retryable command whose file is already small is genuine offline, not
    // a wedge — the drain owns its retry, and stamping its token here would
    // spend it on nothing.
    if (result.outcome === 'under-threshold' && item.status === 'retryable') {
      continue;
    }
    // `under-threshold` requeues with null facts: the file at the stored
    // address is already sendable, so the record needs no correction.
    const reencoded: ReencodedEvidenceFacts | null =
      result.outcome === 'reencoded'
        ? {
            localUri: result.uri,
            bytes: result.bytes,
            digest: digestOf(result.uri),
          }
        : null;
    if (!(await requeueOversizedEvidenceUpload(item.commandId, reencoded))) continue;
    healed += 1;
    if (result.outcome === 'reencoded') discardHealedOriginal(item.localUri);
  }
  return healed;
}

/**
 * The durable file's size, or null when it is gone or unreadable — the same
 * failure direction as `digestOf` above: null never revives a command, so an
 * unreadable file degrades to "leave it dead", never to "upload something we
 * could not measure".
 */
function sizeOf(fileUri: string): number | null {
  try {
    const file = new File(fileUri);
    if (!file.exists) return null;
    return file.size ?? null;
  } catch {
    return null;
  }
}

/**
 * Drop the full-resolution original, but ONLY after the store has committed
 * the new address.
 *
 * Ordering is the safety property: the requeue's `mutateStore` has already
 * persisted `localUri` pointing at the sibling, so nothing reads this file
 * again. A failure here is ignored on purpose — an orphaned original is disk
 * churn, not a defect, and the alternative (throwing out of the loop) would
 * abandon the remaining wedged photos on the same vehicle.
 */
function discardHealedOriginal(fileUri: string): void {
  try {
    const original = new File(fileUri);
    if (original.exists) original.delete();
  } catch (cause) {
    console.warn(
      '[oversized-upload-heal] could not delete the superseded original',
      cause
    );
  }
}
