import { Directory, File, Paths } from 'expo-file-system';
import {
  ensureCommand,
  localId,
  mutateStore,
  newSession,
  normalizeSession,
  readStore,
  sessionKey,
  waitForStore,
} from './store';
import type {
  DurableInspectionSession,
  InspectionPhase,
  InspectionTripScope,
  OfflineCommand,
  SignatureRole,
} from './store';
import { INSPECTION_PHOTO_CAP } from '@billingclerk/shared/inspection-shared';
import {
  classifyEvidence,
  EvidenceRejectedError,
} from './evidence-integrity';
import {
  ConditionMarkRejectedError,
  attestationSurvivingConditions,
} from './condition-repository';
import {
  normalizeStopFeedbackNotes,
  type StopFeedbackAnswer,
} from '@billingclerk/shared/mobile/stop-feedback-contract';
import { mobileTripMovementKey } from '@billingclerk/shared/mobile/trip-execution-contract';
import type { RefusalReasonStatus } from '@/offline/driver-outbox-contract';
export { subscribeOfflineStore } from './store';
/** The command lifecycle lives in its own module (600-LOC ratchet); this stays
 *  the import surface every screen and the sync loop already use. */
export {
  claimCommand,
  clearRefusalBackoff,
  completeCommand,
  deferCommand,
  recoverInterruptedCommands,
  resetInspectionToken,
  resumeAuthenticationCommands,
  resumeRefusedWorkflowCommands,
  releaseConfirmsAwaitingPrerequisite,
  retireSupersededConfirms,
} from './command-repository';
export {
  assertStopCloseout,
  closeOutStopIfComplete,
  dismissStopFeedbackForStop,
  locallyAccountedVehicleIds,
  sessionsForStop,
  submitStopFeedbackForStop,
} from './closeout-repository';
export {
  ConditionMarkRejectedError,
  attestNoDamage,
  attestationSurvivingConditions,
  conditionMarkCountsByVehicle,
  conditionSummaryForLoad,
  enqueueConditionMark,
  liveConditionMarks,
  removeConditionMark,
  replaceConditionMark,
  type ConditionMarkInput,
  type ConditionSummary,
} from './condition-repository';

export type {
  DurableInspectionSession,
  InspectionCondition,
  InspectionPhase,
  InspectionTripScope,
  OfflineCommand,
  OfflineCommandKind,
  OfflineCommandStatus,
  QueuedDamage,
  QueuedEvidence,
  QueueStatus,
  SignatureRole,
  StopFeedbackState,
} from './store';

export async function loadSession(
  loadId: string,
  phase: InspectionPhase,
  vehicleId: string | null,
  tripScope: InspectionTripScope | null = null
): Promise<DurableInspectionSession> {
  await waitForStore();
  const store = await readStore();
  return (
    store.sessions[sessionKey(loadId, phase, vehicleId, tripScope)] ??
    newSession(loadId, phase, vehicleId, tripScope)
  );
}

/**
 * The fields a screen may write. Everything else — evidence, damages, token,
 * inspectionId, the sync timestamps — belongs to the outbox and is only ever
 * written from inside a command's own mutation.
 */
const DRIVER_EDITABLE_FIELDS = [
  'signerName',
  'odometer',
  'conditions',
  'comments',
  'signatures',
  'signatureLocation',
  'feedback',
] as const satisfies readonly (keyof DurableInspectionSession)[];

export async function saveSession(
  session: DurableInspectionSession
): Promise<DurableInspectionSession> {
  return patchSession(session, session);
}

/**
 * Apply ONLY `patch`'s driver-editable fields onto the STORED session (the
 * snapshot is the base solely for a session not yet stored). The screen's ref
 * can be older than the store (a sync or a re-hydration published it), and
 * writing its other fields back regressed a name already on disk
 * (D-2026-0909-9, C-81). Merging keeps the sync's remoteIds, and retracts
 * `conditionNoDamageAt` in the same write that records a contradicting chip.
 */
export async function patchSession(
  session: DurableInspectionSession,
  patch: Partial<DurableInspectionSession>
): Promise<DurableInspectionSession> {
  return mutateStore((store) => {
    const current = store.sessions[session.key] ?? normalizeSession(session);
    const edits: Partial<DurableInspectionSession> = {};
    for (const field of DRIVER_EDITABLE_FIELDS) {
      if (field in patch) Object.assign(edits, { [field]: patch[field] });
    }
    const merged = { ...current, ...edits };
    const next = normalizeSession({
      ...merged,
      conditionNoDamageAt: attestationSurvivingConditions(merged),
      updatedAt: new Date().toISOString(),
    });
    store.sessions[session.key] = next;
    return next;
  });
}

function evidenceDirectory(session: DurableInspectionSession): Directory {
  return new Directory(
    Paths.document,
    'inspection-evidence',
    session.loadId,
    session.vehicleId ?? 'legacy',
    session.phase.toLowerCase()
  );
}

async function durableCopy(
  sourceUri: string,
  session: DurableInspectionSession,
  name: string
): Promise<File> {
  const directory = evidenceDirectory(session);
  directory.create({ idempotent: true, intermediates: true });
  const destination = new File(directory, name);
  await new File(sourceUri).copy(destination, { overwrite: true });
  return destination;
}

export async function enqueuePhoto(
  session: DurableInspectionSession,
  sourceUri: string,
  angle: string | null,
  /** LOCAL QueuedDamage.id when this shot is a close-up of a condition mark
   *  (§7). Angle-less by construction: classifyEvidence exempts angle-less
   *  photos from the duplicate rule, which is right for two shots of the same
   *  scratch. */
  conditionMarkId: string | null = null
): Promise<DurableInspectionSession> {
  const id = localId();
  const destination = await durableCopy(sourceUri, session, `${id}.jpg`);
  try {
    // Judge the DURABLE COPY, not the camera's temp file: a copy that silently
    // truncated is exactly the failure this is here to catch, and the copy is
    // what actually gets uploaded.
    const facts = { bytes: destination.size, digest: destination.md5 };

    return await mutateStore((store) => {
      const current = store.sessions[session.key] ?? normalizeSession(session);
      // Inside the mutation, so two shutters fired in the same instant are
      // compared against the same list one after the other rather than both
      // reading an empty one. mutateStore serializes and propagates the throw.
      const rejection = classifyEvidence({ ...facts, angle }, current.evidence);
      if (rejection) throw new EvidenceRejectedError(rejection);
      // The photo cap is enforced HERE, at the durable write, not only drawn in
      // the sheet. The sheet's check gates entry into close-up mode; the shutter
      // after it was unbounded. A breach is discovered by the server as a 409,
      // which classifies as blocked, which is terminal — and every
      // `upload-evidence` command sits inside the uploadsDone barrier, so one
      // over-cap close-up made the whole inspection permanently unsignable with
      // no evidence-delete UI to recover it.
      if (current.evidence.length >= INSPECTION_PHOTO_CAP) {
        throw new ConditionMarkRejectedError(
          `This vehicle already has ${INSPECTION_PHOTO_CAP} photos for this phase.`
        );
      }
      if (conditionMarkId) {
        const mark = current.damages.find(
          (item) => item.id === conditionMarkId && !item.removedAt
        );
        if (!mark) {
          throw new ConditionMarkRejectedError('That condition mark is no longer here.');
        }
        if (current.signedAt) {
          throw new ConditionMarkRejectedError(
            'This inspection is signed. Its condition report can no longer be changed.'
          );
        }
      }
      const next = normalizeSession({
        ...current,
        evidence: [
          ...current.evidence,
          {
            id,
            angle,
            localUri: destination.uri,
            status: 'queued',
            attempts: 0,
            remoteId: null,
            error: null,
            digest: facts.digest,
            bytes: facts.bytes,
            conditionMarkId,
          },
        ],
        updatedAt: new Date().toISOString(),
      });
      store.sessions[session.key] = next;
      ensureCommand(store, next, 'upload-evidence', id);
      return next;
    });
  } catch (cause) {
    if (destination.exists) destination.delete();
    throw cause;
  }
}

/*
 * `enqueueDamage`, `updateEvidence` and `updateDamage` used to live here and are
 * all gone. `enqueueDamage` lost its only caller with the damage step;
 * `updateDamage` was the poison path — patching a mark whose command already
 * exists re-sends a changed payload under the SAME requestId, which the server
 * answers as an idempotency collision, a 409, which is terminal. Condition
 * marks are written through enqueueConditionMark and edited through
 * replaceConditionMark, which re-mints the command.
 */

export async function stageSignature(
  session: DurableInspectionSession,
  role: SignatureRole,
  sourceUri: string
): Promise<DurableInspectionSession> {
  const destination = await durableCopy(
    sourceUri,
    session,
    `${role}-signature-${localId()}.png`
  );
  try {
    return await mutateStore((store) => {
      const current = store.sessions[session.key] ?? normalizeSession(session);
      const next = normalizeSession({
        ...current,
        signatures: { ...current.signatures, [role]: destination.uri },
        updatedAt: new Date().toISOString(),
      });
      store.sessions[session.key] = next;
      return next;
    });
  } catch (cause) {
    if (destination.exists) destination.delete();
    throw cause;
  }
}

/** `declaredSignerName` passed READINESS on this tap and is stamped onto the
 *  sign command here; see `OfflineCommand.signerName` (D-2026-0909-9). */
export async function queueInspectionFinish(
  session: DurableInspectionSession,
  declaredSignerName: string | null = null
): Promise<DurableInspectionSession> {
  return mutateStore((store) => {
    const current = store.sessions[session.key] ?? normalizeSession(session);
    const now = new Date().toISOString();
    const next = normalizeSession({
      ...current,
      finishQueuedAt: current.finishQueuedAt ?? now,
      updatedAt: now,
    });
    store.sessions[session.key] = next;
    if (!next.token) ensureCommand(store, next, 'mint-token', null);
    for (const item of next.evidence.filter((value) => value.status !== 'done')) {
      ensureCommand(store, next, 'upload-evidence', item.id);
    }
    for (const item of next.damages.filter(
      (value) => value.status !== 'done' && !value.removedAt
    )) {
      ensureCommand(store, next, 'upload-damage', item.id);
    }
    // A tombstoned mark still needs its delete re-queued after an app kill, or
    // a mark the driver removed silently stays on the signed document.
    for (const item of next.damages.filter((value) => value.removedAt)) {
      ensureCommand(store, next, 'delete-damage', item.id);
    }
    ensureCommand(store, next, 'save-fields', null);
    const sign = ensureCommand(store, next, 'sign-inspection', null);
    // Re-stamped while unsent, so a corrected spelling wins; a `done` command
    // is a signature the server already holds and its name is now history.
    const declared = declaredSignerName?.trim();
    if (declared && sign.status !== 'done' && sign.signerName !== declared) {
      sign.signerName = declared;
      sign.updatedAt = now;
    }
    if (!next.tripScope) ensureCommand(store, next, 'confirm-workflow', null);
    return next;
  });
}

export async function queueStopFeedback(
  session: DurableInspectionSession,
  answer: StopFeedbackAnswer,
  notes: string
): Promise<DurableInspectionSession> {
  return mutateStore((store) => {
    const current = store.sessions[session.key] ?? normalizeSession(session);
    if (!current.finishQueuedAt) {
      throw new Error(
        'Stop feedback is available only after the inspection is signed.'
      );
    }
    const next = normalizeSession({
      ...current,
      feedback: {
        answer,
        notes: normalizeStopFeedbackNotes(notes),
        dismissedAt: null,
        submittedAt: current.feedback.submittedAt,
      },
      updatedAt: new Date().toISOString(),
    });
    store.sessions[session.key] = next;
    ensureCommand(store, next, 'submit-feedback', null);
    return next;
  });
}

export async function dismissStopFeedback(
  session: DurableInspectionSession
): Promise<DurableInspectionSession> {
  return mutateStore((store) => {
    const current = store.sessions[session.key] ?? normalizeSession(session);
    const next = normalizeSession({
      ...current,
      feedback: {
        ...current.feedback,
        dismissedAt: new Date().toISOString(),
      },
      updatedAt: new Date().toISOString(),
    });
    store.sessions[session.key] = next;
    return next;
  });
}

export async function queueInspectionSync(
  session: DurableInspectionSession
): Promise<DurableInspectionSession> {
  return mutateStore((store) => {
    const current = store.sessions[session.key] ?? normalizeSession(session);
    store.sessions[session.key] = current;
    if (!current.token) ensureCommand(store, current, 'mint-token', null);
    for (const item of current.evidence.filter((value) => value.status !== 'done')) {
      ensureCommand(store, current, 'upload-evidence', item.id);
    }
    for (const item of current.damages.filter(
      (value) => value.status !== 'done' && !value.removedAt
    )) {
      ensureCommand(store, current, 'upload-damage', item.id);
    }
    for (const item of current.damages.filter((value) => value.removedAt)) {
      ensureCommand(store, current, 'delete-damage', item.id);
    }
    return current;
  });
}

export async function listSessionCommands(
  sessionKeyValue: string
): Promise<OfflineCommand[]> {
  await waitForStore();
  const store = await readStore();
  return Object.values(store.commands)
    .filter((command) => command.sessionKey === sessionKeyValue)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export async function loadSessionByKey(
  sessionKeyValue: string
): Promise<DurableInspectionSession | null> {
  await waitForStore();
  const store = await readStore();
  return store.sessions[sessionKeyValue] ?? null;
}

/**
 * Trip movements whose signed inspection is not yet authoritative on server.
 *
 * The Trip outbox drains after the inspection queue and treats this as a
 * cross-queue barrier. A locally drawn signature is not enough: only the
 * `sign-inspection` command reaching `done` clears the movement key.
 */
export async function pendingTripInspectionMovementKeys(): Promise<Set<string>> {
  await waitForStore();
  const store = await readStore();
  const pending = new Set<string>();
  for (const session of Object.values(store.sessions)) {
    if (!session.tripScope || !session.finishQueuedAt || session.signedAt) continue;
    pending.add(
      mobileTripMovementKey(
        session.tripScope.tripId,
        session.tripScope.movementId,
        session.phase
      )
    );
  }
  return pending;
}

export interface OfflineLoadSummary {
  pending: number;
  blocked: number;
  syncing: number;
  /** Server refusals that can still clear. NOT exclusive of `pending` — the
   *  workflow panel gates its whole banner on `pending`, so subtracting these
   *  would make a refused load render nothing at all. */
  needsAttention: number;
  /**
   * Confirms deliberately withheld by the closeout gate — the stop is not
   * asserted yet, so nothing is being sent and nothing is wrong.
   *
   * EXCLUSIVE of `pending`, unlike `needsAttention`. On a nine-car load with
   * every photo uploaded and every signature landed, counting these as pending
   * tells the driver nine items still need to sync while nine full sync passes,
   * two whole-store JSON rewrites each, run forever against a queue that has
   * nothing eligible in it.
   */
  awaitingCloseout: number;
  /** The refusal reason to show for this load, or null. */
  reason: string | null;
  /**
   * The refusal's `detail` payload and the server's own prose, carried beside
   * the reason and picked by the same rule.
   *
   * `reason` alone cannot render an `insufficient_evidence` refusal: the angles
   * the server named live in `detail`, which is why `missingAnglesFromDetail`
   * exists and, until the closeout, had nothing to read. `error` is the
   * fallback for a reason a newer server grew and this build has no copy for —
   * an older binary must quote the server rather than invent a sentence.
   */
  reasonDetail: unknown;
  reasonError: string | null;
  /**
   * The status of the row those three fields came from.
   *
   * Always `needs_attention` here when set: this queue records a reason only
   * for a refused-and-retrying command. It is carried so the merge with the
   * driver outbox can rank a BLOCKED reason above it, and so a consumer that
   * branches on `blocked` first does not print these words over a refusal that
   * is not the one it is reporting (D-2026-0909-8).
   */
  reasonStatus: RefusalReasonStatus;
}

/** A confirm the closeout gate is holding back, rather than a real backlog. */
function isWithheldConfirm(
  command: OfflineCommand,
  session: DurableInspectionSession
): boolean {
  return command.kind === 'confirm-workflow' && session.stopAssertedAt === null;
}

export async function offlineLoadSummaries(): Promise<
  Record<string, OfflineLoadSummary>
> {
  await waitForStore();
  const store = await readStore();
  const summaries: Record<string, OfflineLoadSummary> = {};
  for (const command of Object.values(store.commands)) {
    if (command.status === 'done') continue;
    const session = store.sessions[command.sessionKey];
    if (!session) continue;
    const summary = summaries[session.loadId] ?? {
      pending: 0,
      blocked: 0,
      syncing: 0,
      needsAttention: 0,
      awaitingCloseout: 0,
      reason: null,
      reasonDetail: null,
      reasonError: null,
      reasonStatus: null,
    };
    if (isWithheldConfirm(command, session)) {
      summary.awaitingCloseout += 1;
      summaries[session.loadId] = summary;
      continue;
    }
    summary.pending += 1;
    if (command.status === 'blocked') summary.blocked += 1;
    if (command.status === 'syncing') summary.syncing += 1;
    if (command.status === 'needs_attention') {
      summary.needsAttention += 1;
      // Deterministic pick, not "whichever row came last": Object.values over a
      // Record has no ordering guarantee, and the workflow refusal is the one
      // the driver has to act on.
      if (summary.reason === null || command.kind === 'confirm-workflow') {
        // All three move together. A detail from one command beside a reason
        // from another would print angles the refusal never named.
        summary.reason = command.reason;
        summary.reasonDetail = command.detail;
        summary.reasonError = command.error;
        summary.reasonStatus = 'needs_attention';
      }
    }
    summaries[session.loadId] = summary;
  }
  return summaries;
}

export async function pendingSessionKeys(): Promise<string[]> {
  await waitForStore();
  const store = await readStore();
  return [
    ...new Set(
      Object.values(store.commands)
        .filter((command) => {
          if (command.status === 'done') return false;
          const session = store.sessions[command.sessionKey];
          // A session whose ONLY outstanding command is a withheld confirm has
          // nothing eligible to send. Returning it here makes the provider run
          // a full sync pass for it on every mount, foreground and network
          // flip — two whole-store JSON rewrites apiece — forever.
          if (session && isWithheldConfirm(command, session)) return false;
          return true;
        })
        .map((command) => command.sessionKey)
    ),
  ];
}

/**
 * The wake-up time for the app's only self-retry timer.
 *
 * `needs_attention` MUST be in this filter. It is the sole feeder of that timer
 * (`providers/offline-sync-provider.tsx`), and a refusal carries a future
 * `nextAttemptAt` by design — so filtering on `retryable` alone writes the
 * backoff and never reads it. The feature would then be inert between app
 * foregroundings: dispatch un-waives a vehicle, the phone sits awake in the
 * cradle, and nothing retries until the radio flaps or the driver reopens the
 * app. Every unit test would still pass.
 */
export async function nextInspectionRetryAt(): Promise<string | null> {
  await waitForStore();
  const store = await readStore();
  return (
    Object.values(store.commands)
      .filter(
        (command) =>
          (command.status === 'retryable' ||
            command.status === 'needs_attention') &&
          command.nextAttemptAt !== null
      )
      .map((command) => command.nextAttemptAt as string)
      .sort()[0] ?? null
  );
}


export async function discardSessionFiles(
  session: DurableInspectionSession
): Promise<void> {
  if (session.completedAt === null) return;
  const directory = evidenceDirectory(session);
  if (directory.exists) directory.delete();
}
