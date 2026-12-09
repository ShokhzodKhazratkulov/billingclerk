/**
 * Recovery for the installs the 413 already killed.
 *
 * CONFIRMED PROD DEFECT: inspection photos have never landed in prod — 0 rows,
 * ever. Vercel rejects a request body over ~4.5MB with a 413 at the edge,
 * BEFORE the handler runs, so the response carries no `reason`;
 * `classifySyncFailure` sees an unnamed 4xx and answers `blocked` with
 * `nextAttemptAt: null`, which `claimCommand` refuses for the life of the
 * install. And because `nextEligibleCommand`'s `uploadsDone` barrier is
 * `.every(status === 'done')` over ALL `upload-evidence`/`upload-damage`
 * commands, one dead photo holds save-fields, sign-inspection and
 * confirm-workflow shut for that vehicle FOREVER. The capture-time downscale
 * that shipped beside this fixes the next photo; it cannot touch the ones
 * already sitting in the outbox.
 *
 * A PLAIN blocked→queued requeue would be worse than doing nothing: the durable
 * file is still the full-resolution original, so the retry re-sends the same
 * oversized body, takes the same 413, and the driver has spent battery to
 * arrive back where they were. The heal is RE-ENCODE THE FILE, THEN REQUEUE —
 * and the re-encode needs `expo-image-manipulator`, which cannot be imported
 * from anything this package's node-environment vitest suite loads.
 *
 * So the work is split the way `photo-downscale-contract.ts` /
 * `photo-downscale.ts` already split theirs. THIS module is the STORE half —
 * zero native imports, fully tested — and it does two things and no more: it
 * LISTS the wedged commands with the file address each one needs healed, and it
 * REQUEUES one by id. The orchestration between them (call the native
 * re-encoder on each uri) lives in `oversized-upload-heal.ts`, which the
 * provider calls and no test loads.
 *
 * SCOPE: `kind === 'upload-evidence'` AND `errorCode === 'http_413'`, and both
 * clauses are load-bearing.
 *
 * - `upload-damage` is EXCLUDED, and not merely because its 409s are terminal.
 *   `settleRemovedMarks` (condition-repository.ts) reads
 *   `upload?.status === 'blocked'` on an `upload-damage` command — together
 *   with `attempts <= 1` and a non-authentication errorCode — to decide that a
 *   removed mark never reached the database and its tombstone may be retired.
 *   Flipping such a command to `queued` would silently withdraw that decision.
 *   Verified in condition-repository.ts:410-415: the predicate names
 *   `upload-damage` only, so an `upload-evidence` requeue cannot reach it.
 * - `http_413` only. Every OTHER blocked upload-evidence errorCode describes a
 *   refusal re-encoding cannot fix — a 409 photo-cap breach, a 422 for a file
 *   that is gone, a 403 — and reviving those would put commands on the radio
 *   that can never be accepted.
 */
import { mutateStore, readStore, updateCommandItem } from './store';

/**
 * The size above which a queued file is re-encoded before its command is
 * revived.
 *
 * Vercel's platform ceiling is ~4.5MB on the whole REQUEST, and a photo upload
 * is multipart: the JPEG plus the token, clientMutationId, angle and damageId
 * parts and their boundaries. 2MB is deliberately well under half of that, so
 * the heal has no chance of landing a body that squeaks past the encoder and
 * back into a 413.
 *
 * It is also far ABOVE what a correctly downscaled photo weighs — the shared
 * budget is a 1920px long edge at JPEG q0.8, which lands in the hundreds of
 * kilobytes — so this threshold does not re-encode files that are already fine.
 * A file still over 2MB after the manipulator has had its turn is one this
 * client cannot shrink, and the requeue below becomes a single bounded probe
 * rather than a loop.
 */
export const OVERSIZED_UPLOAD_HEAL_THRESHOLD_BYTES = 2 * 1024 * 1024;

/** One wedged command, with the file address its heal has to rewrite. */
export interface WedgedEvidenceUpload {
  commandId: string;
  /** The durable copy's uri — rebased by `normalizeSession`, so it is the path
   *  on THIS install rather than whichever container wrote it. */
  localUri: string;
  /** How the wedge presents in the store — the heal branches on this. */
  status: 'blocked' | 'retryable';
  /** Whether the exactly-once `refusalResumedAt` token is already spent. */
  stamped: boolean;
}

/** What the re-encode actually produced, or null when it did not need to run. */
export interface ReencodedEvidenceFacts {
  /** The SIBLING file the heal wrote. The re-encode never overwrites the
   *  original — see `reencodeOversizedToSibling` — so reviving the command
   *  means re-addressing the evidence row at the new file, not just restating
   *  its size. Both files exist at the instant of this mutation. */
  localUri: string;
  bytes: number;
  /** Recomputed content digest, or null when it could not be read back. */
  digest: string | null;
}

/**
 * Every `upload-evidence` command a 413 has wedged, in EITHER of the two
 * disguises the platform limit wears on a device.
 *
 * The edge rejects an oversized body before the handler runs, and what the
 * CLIENT records depends on how the socket died:
 *
 *  - The 413 response arrived intact → `ApiRequestError` → `blocked` /
 *    `http_413`. The shape this recovery originally targeted.
 *  - The edge reset the connection mid-body → React Native's fetch throws a
 *    bare TypeError → `retryable` / `network_unreachable`. The drain then
 *    re-sends the SAME full-resolution file on every pass, takes the same
 *    reset, and records the same "offline" — an unbounded upload loop that
 *    never leaves a server-side trace, indistinguishable in the store from a
 *    driver with no signal. Measured live 2026-08-17: sync taps produced ZERO
 *    function invocations while the queue showed every photo failed.
 *
 * Both shapes are listed; the ORACLE for whether a command belongs to this
 * recovery is the FILE — the heal layer measures it, and only an oversized
 * file (or a blocked 413, whose refusal names itself) is treated. A small
 * file under `retryable` is genuine offline and stays with the drain.
 *
 * `refusalResumedAt` no longer gates the LIST for blocked 413s — a spent token
 * with a small file is the "single bounded probe" that already re-blocked, and
 * the heal layer may revive it once per launch (see `allowStamped` on the
 * requeue). Stamped retryables are excluded here: a stamp means the re-encode
 * already ran, so the file is small and the drain owns it.
 *
 * A command whose session or evidence row is gone is skipped rather than
 * returned: there is no file to heal and no payload to build.
 * `pruneOrphanCommands` is the path that retires it.
 */
export async function listOversizedBlockedEvidenceUploads(): Promise<
  WedgedEvidenceUpload[]
> {
  const store = await readStore();
  const wedged: WedgedEvidenceUpload[] = [];
  for (const command of Object.values(store.commands)) {
    if (!isHealCandidate(command)) continue;
    const session = store.sessions[command.sessionKey];
    if (!session) continue;
    const item = session.evidence.find((value) => value.id === command.entityId);
    if (!item) continue;
    wedged.push({
      commandId: command.id,
      localUri: item.localUri,
      status: command.status as 'blocked' | 'retryable',
      stamped: command.refusalResumedAt !== null,
    });
  }
  return wedged;
}

/**
 * Revive one healed command.
 *
 * `reencoded` is what the native helper reported. It is passed in rather than
 * measured here because measuring it needs the `File` API, and this module must
 * stay importable by the node suite.
 *
 * ONLY VERIFIED HEALS REACH HERE. `reencodeOversizedToSibling` answers with a
 * discriminated outcome and `healOversizedEvidenceUploads` calls this function
 * for exactly two of the four: `reencoded` (facts describing the new sibling
 * file) and `under-threshold` (null facts — the file as stored is already
 * sendable, because the 413 predates the capture-time downscale or an earlier
 * pass already shrank it). `missing` and `failed` never call in at all, which
 * is the whole correction: this requeue burns the exactly-once
 * `refusalResumedAt` token below, and spending it on a re-encode that OOMed
 * would leave the vehicle permanently unsignable under the build advertising
 * the fix. Those two outcomes keep the token and are retried once per LAUNCH
 * instead — see the failed-uri set in `oversized-upload-heal.ts`.
 *
 * CRASH-SAFE IN BOTH DIRECTIONS, and that is what the single mutation buys.
 * The heal writes a NEW sibling file and never touches the original, so at the
 * instant this runs BOTH files are on disk; `localUri`, `bytes` and `digest`
 * flip together with `status` inside one `mutateStore`, which serializes and
 * persists atomically. A kill before it: the row still addresses the original,
 * the command is still blocked with `refusalResumedAt === null`, next launch
 * re-heals. A kill after it: the row addresses a complete, correctly sized
 * file. There is no window in which the record points at a truncated or absent
 * photo — the failure mode an in-place overwrite had, given that
 * `expo-file-system`'s `copy(…, { overwrite: true })` is delete-then-copy.
 *
 * A still-oversized-after-re-encode file remains a bounded probe: it takes one
 * more 413, lands `blocked` again with `refusalResumedAt` stamped, and the
 * default requeue refuses it. The `allowStamped` escape revives a stamped
 * command only when the heal layer has MEASURED its file under the threshold —
 * an oversized one can never re-enter the queue through it.
 *
 * EXACTLY-ONCE VIA `refusalResumedAt`, REUSED rather than newly added. The
 * field already exists on `OfflineCommand`, is already hydrated by
 * `readStoreUnsafe`, and its only other writer — `resumeRefusedWorkflowCommands`
 * — filters `kind === 'confirm-workflow'`, which is disjoint from this
 * function's `kind === 'upload-evidence'`, so no command can ever be claimed by
 * both. A NEW field was the alternative and it is the riskier one HERE of all
 * places: `readStoreUnsafe`'s command hydration is the only migration commands
 * get, its own comment records that a missed `?? null` there reads back
 * `undefined` while the type claims otherwise, that the `as unknown as
 * DurableStore` cast hides it from tsc, and that no fixture-seeded unit test
 * can catch it — and the population this whole function exists for is precisely
 * the pre-upgrade store that migration runs on.
 *
 * A process-lifetime flag would not do: sync re-runs on mount, on every
 * foreground, on every network flip and on every retry tick, so a photo that
 * genuinely cannot be shrunk would be re-encoded, re-sent, re-refused and
 * re-queued forever — an unbounded upload loop on a driver's data plan.
 *
 * Field hygiene mirrors `resumeRefusedWorkflowCommands` exactly, including
 * `updateCommandItem`: without it the command reads `queued` while the evidence
 * row the thumbnail draws still reads `blocked` (C-2 in reverse — the store
 * healed and the UI still claiming dead). `attempts` is deliberately untouched,
 * so the replay goes out under the SAME requestId and the server's idempotency
 * ledger still recognises it.
 *
 * Returns false when the command no longer matches — already resumed, already
 * settled, gone — so a caller that raced another pass cannot double count.
 */
export async function requeueOversizedEvidenceUpload(
  commandId: string,
  reencoded: ReencodedEvidenceFacts | null,
  options?: {
    /**
     * Revive a command whose exactly-once token is already spent. The heal
     * layer passes this ONLY for a blocked `http_413` whose measured file is
     * already under the threshold, and bounds it to once per LAUNCH — so a
     * small file that somehow keeps taking 413s costs one probe per app start,
     * never a loop on the driver's data plan.
     */
    allowStamped?: boolean;
  }
): Promise<boolean> {
  return mutateStore((store) => {
    const command = Object.values(store.commands).find(
      (value) => value.id === commandId
    );
    if (!command || !isHealCandidate(command)) return false;
    if (command.refusalResumedAt !== null && !options?.allowStamped) {
      return false;
    }
    const now = new Date().toISOString();
    command.status = 'queued';
    // Null, not a backoff: a future nextAttemptAt fails `isDue` and the command
    // would sit unselected until something else armed the timer.
    command.nextAttemptAt = null;
    command.errorCode = null;
    command.error = null;
    command.reason = null;
    command.detail = null;
    command.refusalResumedAt = now;
    command.updatedAt = now;
    const session = store.sessions[command.sessionKey];
    if (!session) return true;
    if (reencoded) {
      // ADDRESS AND FACTS TOGETHER, in this one mutation. The stored row was
      // measured at ENQUEUE against the original file; the heal wrote a
      // SIBLING and left that original alone, so re-pointing `localUri` is not
      // bookkeeping — it is the step that makes the requeued command upload the
      // downscaled bytes instead of the ones that took the 413. Splitting it
      // from the status flip would reintroduce exactly the window the sibling
      // write exists to close. `bytes` and `digest` describe the new file
      // (`digest` recomputed by the caller, which is the layer that legally
      // holds the `File` API); leaving them stale would be survivable —
      // `classifyEvidence` reads an EXISTING row's `digest` only as a comparand
      // for a NEW capture's duplicate check and reads its `bytes` nowhere at
      // all — but a record must not describe bytes that are not at its address.
      session.evidence = session.evidence.map((item) =>
        item.id === command.entityId
          ? {
              ...item,
              localUri: reencoded.localUri,
              bytes: reencoded.bytes,
              digest: reencoded.digest,
            }
          : item
      );
    }
    updateCommandItem(session, command);
    session.updatedAt = now;
    return true;
  });
}

/**
 * The two store shapes an edge 413 leaves behind — see the list function's
 * comment for how each arises. `upload-damage` stays excluded (its blocked
 * status is read by `settleRemovedMarks` as evidence a row never landed), and
 * every OTHER blocked errorCode names a refusal re-encoding cannot fix.
 *
 * The stamped/unstamped gate deliberately lives in the REQUEUE (and its
 * `allowStamped` escape), not here: the list must surface spent-token blocked
 * 413s so the heal layer can give a small file its once-per-launch second
 * chance, but a stamped RETRYABLE is excluded outright — its stamp proves the
 * re-encode already ran, so the file is small and the drain owns the retry.
 */
function isHealCandidate(command: {
  kind: string;
  status: string;
  errorCode: string | null;
  refusalResumedAt: string | null;
}): boolean {
  if (command.kind !== 'upload-evidence') return false;
  if (command.status === 'blocked' && command.errorCode === 'http_413') {
    return true;
  }
  return (
    command.status === 'retryable' &&
    command.errorCode === 'network_unreachable' &&
    command.refusalResumedAt === null
  );
}
