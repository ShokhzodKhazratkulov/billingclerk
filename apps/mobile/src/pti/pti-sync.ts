import * as Network from 'expo-network';
import { ApiRequestError } from '@/lib/api-error';
import {
  CLIENT_ERROR_CEILING,
  classifySyncFailure,
  pendingLocalStateError,
  retryDelayMs,
} from '@/inspection/sync-contract';
import { toSubmissionItems, type PtiTemplate } from './pti-domain';
import { isUnsentPtiCommand } from './pti-store';
import {
  claimPtiCommand,
  completePtiCommand,
  deferPtiCommand,
  listDraftCommands,
  loadDraftForSync,
  retirePtiDraft,
  type PtiDraft,
} from './pti-repository';
import { recordDemoPtiSubmission } from './pti-demo-fixtures';
import { nextEligiblePtiCommand, ptiFailureCode } from './pti-sync-contract';
import { submitPti, uploadPtiPhoto } from './pti-transport';

/**
 * Drains a single draft's outbox. Mirrors `inspection/sync.ts`'s shape
 * (claim → execute → complete/defer, one active run per key, offline
 * short-circuit) with a much smaller command set: exactly one
 * `submit-inspection` command per draft, plus one `upload-photo` per queued
 * photo. Retry classification reuses `inspection/sync-contract`'s
 * `classifySyncFailure` rather than re-deriving it — that function is pure
 * (keyed only off `ApiRequestError` status codes), already exhaustively
 * tested, and is the existing "how do we tell retryable from permanent"
 * helper in this codebase.
 */

export interface PtiSyncSummary {
  completed: number;
  blocked: number;
  pending: number;
  offline: boolean;
  draft: PtiDraft | null;
}

const activeRuns = new Map<string, Promise<PtiSyncSummary>>();

/** The template is required to rebuild the submission item list from stored
 *  answers — the caller (offline-sync-provider) supplies it from whatever
 *  it has cached (today's response), since drafts do not store the whole
 *  template. If it is unavailable, the submit command is left queued rather
 *  than guessed at. */
export type PtiTemplateLookup = (templateId: string) => PtiTemplate | null;

async function executeCommand(
  draft: PtiDraft,
  kind: 'submit-inspection' | 'upload-photo',
  entityId: string | null,
  requestId: string,
  templateLookup: PtiTemplateLookup,
  demo: boolean
): Promise<{ resultId?: string | null; inspectionId?: string }> {
  if (kind === 'submit-inspection') {
    const template = templateLookup(draft.templateId);
    if (!template) {
      // NAMED as a wait on local state, not a client fault: the template
      // arrives with the next successful `pti/today`, so this must not be
      // counted against `CLIENT_ERROR_CEILING` and retired.
      throw pendingLocalStateError(
        'The inspection checklist is not cached on this device yet.'
      );
    }
    const items = toSubmissionItems(template, draft.answers);
    if (demo) {
      const inspectionId = `demo-${draft.clientMutationId}`;
      // The demo's Today card and history read a module-level fixture state,
      // and THIS is the moment it changes: the submission was accepted. Before
      // this, `demoPtiToday()` was a constant, so a fully answered, signed,
      // zero-defect PTI left Today reading "49 checks · Due now" (finding 16).
      recordDemoPtiSubmission(draft.type, inspectionId);
      return { inspectionId };
    }
    const response = await submitPti(draft, items);
    return { inspectionId: response.inspection.id };
  }
  const photo = draft.photos.find((item) => item.id === entityId);
  if (!photo) throw new ApiRequestError(422, 'Queued photo metadata is missing.');
  if (!draft.inspectionId) {
    // Likewise a wait, not a fault: the submit command drains ahead of the
    // photos and projects the id onto the draft.
    throw pendingLocalStateError('The inspection has not finished submitting yet.');
  }
  if (demo) return { resultId: `demo-photo-${entityId ?? requestId}` };
  const response = await uploadPtiPhoto(draft.inspectionId, photo, requestId);
  return { resultId: response.photo.id };
}

async function runPtiSync(
  draftKeyValue: string,
  templateLookup: PtiTemplateLookup,
  demo: boolean,
  authenticationKey: string | null
): Promise<PtiSyncSummary> {
  let draft = await loadDraftForSync(draftKeyValue);
  if (!draft) {
    return { completed: 0, blocked: 0, pending: 0, offline: false, draft: null };
  }

  const network = demo ? { isConnected: true, isInternetReachable: true } : await Network.getNetworkStateAsync().catch(() => ({
    isConnected: true,
    isInternetReachable: true,
  }));
  if (network.isConnected === false || network.isInternetReachable === false) {
    const commands = await listDraftCommands(draftKeyValue);
    return {
      completed: commands.filter((command) => command.status === 'done').length,
      blocked: commands.filter((command) => command.status === 'blocked').length,
      pending: commands.filter((command) => isUnsentPtiCommand(command.status)).length,
      offline: true,
      draft,
    };
  }

  let stop = false;
  while (!stop) {
    draft = (await loadDraftForSync(draftKeyValue)) ?? draft;
    const commands = await listDraftCommands(draftKeyValue);
    const command = nextEligiblePtiCommand(commands, new Date());
    if (!command) break;
    const claimed = await claimPtiCommand(command.id);
    if (!claimed) continue;
    try {
      const result = await executeCommand(
        draft,
        claimed.kind,
        claimed.entityId,
        claimed.requestId,
        templateLookup,
        demo
      );
      draft = (await completePtiCommand(claimed.id, result)) ?? draft;
    } catch (cause) {
      const decision = classifySyncFailure(
        cause,
        claimed.attempts,
        new Date(),
        0,
        // PTI OPTS IN to the client-fault ceiling (C-74). A submit that can
        // never be built — the multipart part shape the runtime stopped
        // accepting, a signature file that is gone — used to retry forever as
        // `network_unreachable` and told the driver to wait for a connection
        // they already had. Three attempts, then it is retired as
        // `client_error` and the success screen offers the escape hatch.
        CLIENT_ERROR_CEILING
      );
      // PTI keeps the two-status contract. `needs_attention` is reason-gated on
      // the /api/mobile/v1 workflow route, which PTI never calls, so this arm is
      // unreachable today — it exists because widening the SHARED decision must
      // not be able to hand PTI a status its durable enum (pti-store.ts) cannot
      // hold. Never replace this with a cast: `use-pti-draft.ts`'s
      // submissionState falls through to 'acknowledged', so an unhandled status
      // would tell a driver the server accepted a pre-trip inspection it refused.
      const ptiStatus: 'queued' | 'retryable' | 'blocked' =
        decision.status === 'needs_attention' ? 'blocked' : decision.status;
      draft =
        (await deferPtiCommand(claimed.id, {
          status: ptiStatus,
          // The server's own named refusal survives (F3) — see
          // `ptiFailureCode`. An opaque `http_400` cannot be turned into a
          // sentence a driver can act on.
          errorCode: ptiFailureCode(decision.errorCode, decision.reason),
          error: cause instanceof Error ? cause.message : 'Synchronization failed.',
          // A blocked command must carry no backoff. `needs_attention` arrives
          // with a future nextAttemptAt, and PTI's own retry scheduler filters
          // on `retryable` — so keeping it would write a wake-up time nothing
          // reads, on a command nothing will run.
          nextAttemptAt: ptiStatus === 'blocked' ? null : decision.nextAttemptAt,
          // Only read for `authentication_required`, and it is the whole
          // reason PTI can now rejoin the 401 sweep: without WHICH session
          // took the 401, `shouldResumeBlockedRow` cannot tell a genuine
          // re-sign-in from a spin under the key that just refused.
          blockedAuthenticationKey: authenticationKey,
        })) ?? draft;
      stop = decision.stopRun;
    }
  }

  // RELEASE THE DRIVER THE MOMENT THE SUBMIT IS ACKNOWLEDGED (C-72).
  //
  // Until this landed the only garbage collector in the feature was a UI
  // button, and it was gated on EVERY command being done — so one photo that
  // could not upload held the whole draft, and with it the checklist screen's
  // unconditional redirect to the success screen, for the life of the install.
  // A driver with a wedged photo could never start another pre-trip.
  //
  // Retirement is not deletion: the draft stays readable to this loop
  // (`loadDraftForSync`) because the photo commands still need its
  // `inspectionId` and file paths, and `discardDraftKeyIfFullySynced` deletes
  // it for real once they are all terminal. The photos keep draining; the
  // driver stops waiting on them.
  //
  // RETIRE, DO NOT DELETE, and that distinction is the success screen's: the
  // driver may be standing on it right now reading "Logged", the equipment
  // label and the defect count, all of which live on this draft. Deleting here
  // would blank that screen mid-read. The row is collected instead by the
  // three paths that know the driver has moved on — the Done button, the
  // launch reconcile, and `startDraft` minting the next inspection of this
  // type.
  let commands = await listDraftCommands(draftKeyValue);
  const submit = commands.find((command) => command.kind === 'submit-inspection');
  if (submit?.status === 'done') {
    await retirePtiDraft(draftKeyValue, {
      cancelCommands: false,
      reason: 'submit-acknowledged',
    });
    commands = await listDraftCommands(draftKeyValue);
  }
  draft = (await loadDraftForSync(draftKeyValue)) ?? draft;
  return {
    completed: commands.filter((command) => command.status === 'done').length,
    blocked: commands.filter((command) => command.status === 'blocked').length,
    pending: commands.filter((command) => isUnsentPtiCommand(command.status)).length,
    offline: false,
    draft,
  };
}

export function syncPtiDraft(
  draftKeyValue: string,
  templateLookup: PtiTemplateLookup,
  options: { demo?: boolean; authenticationKey?: string | null } = {}
): Promise<PtiSyncSummary> {
  const active = activeRuns.get(draftKeyValue);
  if (active) return active;
  const run = runPtiSync(
    draftKeyValue,
    templateLookup,
    options.demo === true,
    options.authenticationKey ?? null
  ).finally(() => {
    activeRuns.delete(draftKeyValue);
  });
  activeRuns.set(draftKeyValue, run);
  return run;
}

/** Re-exported so callers computing a retry-timer delay (offline-sync-provider)
 *  do not need to import `inspection/sync-contract` directly for this one
 *  value. */
export { retryDelayMs };
