import { File } from 'expo-file-system';
import * as Network from 'expo-network';
import type { DriverWorkflowCommand } from '@/domain/types';

/**
 * The command a queued `confirm-workflow` puts on the wire.
 *
 * DELIBERATELY the legacy pair, not the `complete-*` composite. The reasoning,
 * and the server evidence behind it, lives with the mapping itself in
 * `stop-confirm-command.ts` — moved there when the Stop Closeout became a
 * second caller, so the foreground path and the outbox can never disagree about
 * which command advances a phase.
 */
import { stopConfirmCommand as confirmCommandFor } from './stop-confirm-command';
import { ApiRequestError } from '@/lib/api-error';
import type { WorkflowCommandOptions } from '@/lib/workflow';
import {
  claimCommand,
  completeCommand,
  deferCommand,
  listSessionCommands,
  loadSessionByKey,
  queueInspectionSync,
  recoverInterruptedCommands,
  resetInspectionToken,
  type DurableInspectionSession,
  type InspectionPhase,
  type OfflineCommand,
} from './repository';
import {
  classifySyncFailure,
  nextEligibleCommand,
} from './sync-contract';
import {
  beforeInspectionQaCommand,
  inspectionQaNetworkOffline,
} from './qa';
import {
  deleteDamage,
  mintInspectionToken,
  saveInspectionFields,
  signInspection,
  submitStopFeedback,
  uploadDamage,
  uploadEvidence,
} from './transport';

export interface InspectionSyncOptions {
  authenticationKey: string | null;
  isDemo: boolean;
  executeWorkflow: (
    loadId: string,
    command: DriverWorkflowCommand,
    options?: WorkflowCommandOptions
  ) => Promise<void>;
  onSession?: (session: DurableInspectionSession) => void;
  /**
   * DEMO ONLY, and REQUIRED — not optional (R3-4).
   *
   * In demo mode this is what writes the signature into the fixture, the way
   * the server's inspection row does. The very next command in the SAME drain
   * is `confirm-workflow`, and the demo engine refuses it with
   * `inspection_missing` unless that row exists.
   *
   * It used to be optional, and both call sites type-checked: the background
   * drain (`offline-sync-provider.tsx`) passed it, and the inspection screen's
   * own foreground send — the one "Finish delivery" actually runs — did not.
   * So in demo the signature was never recorded, the confirm went
   * `needs_attention`, and the load never advanced: Today came back saying "A
   * vehicle on this load still needs its inspection" no matter how many times
   * the driver tapped Complete delivery. Measured on the Simulator, 2026-09-08,
   * with a console trace of the drain: `ok sign-inspection` was immediately
   * followed by `FAIL confirm-workflow ... inspection_missing`, and the
   * recorder was never entered.
   *
   * Required so a third call site cannot repeat the omission silently — tsc is
   * the guard, because nothing else was watching this seam.
   */
  onDemoSigned: (
    loadId: string,
    vehicleId: string | null,
    phase: InspectionPhase
  ) => void;
}

export interface InspectionSyncSummary {
  completed: number;
  blocked: number;
  /** Server refusals that can still clear. Counted separately from `blocked`
   *  because they behave oppositely: these retry themselves, and the driver may
   *  be the one who has to resolve them. */
  needsAttention: number;
  pending: number;
  offline: boolean;
  session: DurableInspectionSession;
}

const activeRuns = new Map<string, Promise<InspectionSyncSummary>>();

async function executeCommand(
  session: DurableInspectionSession,
  command: OfflineCommand,
  options: InspectionSyncOptions
): Promise<{ resultId?: string; token?: string; inspectionId?: string }> {
  await beforeInspectionQaCommand(command);
  if (options.isDemo) {
    if (command.kind === 'mint-token') {
      return {
        token: `demo-token-${session.key}`,
        inspectionId: `demo-inspection-${session.loadId}`,
      };
    }
    if (command.kind === 'upload-evidence') {
      return { resultId: `demo-photo-${command.entityId}` };
    }
    if (command.kind === 'upload-damage') {
      return { resultId: `demo-damage-${command.entityId}` };
    }
    if (command.kind === 'delete-damage') {
      return {};
    }
    if (command.kind === 'sign-inspection') {
      // Record the signature in the demo fixture, exactly as the server would.
      //
      // Without this the demo NEVER clears its own refusal: the multi-vehicle
      // gate asks `isVehicleSigned`, which reads `load.inspections`, and a demo
      // signature that writes nothing there leaves the second vehicle owed
      // forever. The Simulator matrix would then walk `needs_attention` into a
      // dead end and report the state as unreachable — the same shape of blind
      // spot that let a coordinate-drift defect ship through a green matrix.
      options.onDemoSigned(session.loadId, session.vehicleId, session.phase);
      return {};
    }
    if (command.kind === 'confirm-workflow') {
      await options.executeWorkflow(
        session.loadId,
        confirmCommandFor(session.phase),
        { requestId: command.requestId }
      );
    }
    if (command.kind === 'submit-feedback') {
      return { resultId: `demo-feedback-${session.key}` };
    }
    return {};
  }

  if (command.kind === 'mint-token') {
    const token = await mintInspectionToken(session);
    return { token: token.token, inspectionId: token.inspectionId };
  }
  if (!session.token) throw new Error('Inspection token is missing.');
  if (command.kind === 'upload-evidence') {
    const item = session.evidence.find((value) => value.id === command.entityId);
    if (!item) throw new ApiRequestError(422, 'Queued photo metadata is missing.');
    if (!new File(item.localUri).exists) {
      throw new ApiRequestError(422, 'The queued photo file is missing from this device.');
    }
    // A close-up carries the SERVER id of its mark, resolved here at SEND time
    // from the mark's durable remoteId. Never bake a local id into a payload.
    let damageId: string | null = null;
    if (item.conditionMarkId) {
      damageId =
        session.damages.find((value) => value.id === item.conditionMarkId)?.remoteId ?? null;
      // A PLAIN Error, not ApiRequestError(422): a LOCAL 422 carries no server
      // reason, and `classifySyncFailure` only softens a refusal it can name —
      // so it would classify as `blocked`, terminal for the life of the install
      // with no retry path, while this condition clears itself on the very next
      // pass. The gate makes it unreachable; reaching it is an alarm, not a
      // fatality.
      if (!damageId) throw new Error('The condition mark has not finished uploading.');
    }
    return {
      resultId: await uploadEvidence(session.token, item, damageId, command.requestId),
    };
  }
  if (command.kind === 'upload-damage') {
    const item = session.damages.find((value) => value.id === command.entityId);
    if (!item) throw new ApiRequestError(422, 'Queued damage metadata is missing.');
    let anchorPhotoId: string | null = null;
    if (item.anchorEvidenceId) {
      anchorPhotoId =
        session.evidence.find((value) => value.id === item.anchorEvidenceId)?.remoteId ?? null;
      if (!anchorPhotoId) throw new Error('The context photo has not finished uploading.');
    }
    return {
      resultId: await uploadDamage(session.token, item, anchorPhotoId, command.requestId),
    };
  }
  if (command.kind === 'delete-damage') {
    const item = session.damages.find((value) => value.id === command.entityId);
    // Both of these are transient by construction — the gate holds the command
    // until the mark has a remoteId — so they retry rather than dying.
    if (!item) throw new Error('The condition mark is no longer on this device.');
    if (!item.remoteId) throw new Error('The condition mark has not finished uploading.');
    await deleteDamage(session.token, item.remoteId);
    return {};
  }
  if (command.kind === 'save-fields') {
    await saveInspectionFields(session);
    return {};
  }
  if (command.kind === 'sign-inspection') {
    await signInspection(
      session,
      command.requestId,
      session.signatureLocation ?? undefined,
      // The name the COMMAND was minted with, not another read of the session
      // this drain happens to be holding (D-2026-0909-9).
      command.signerName
    );
    return {};
  }
  if (command.kind === 'submit-feedback') {
    return {
      resultId: await submitStopFeedback(session, command.requestId),
    };
  }
  await options.executeWorkflow(
    session.loadId,
    confirmCommandFor(session.phase),
    { requestId: command.requestId }
  );
  return {};
}

async function runInspectionSync(
  sessionKey: string,
  options: InspectionSyncOptions
): Promise<InspectionSyncSummary> {
  await recoverInterruptedCommands(sessionKey);
  let session = await loadSessionByKey(sessionKey);
  if (!session) throw new Error('Saved inspection session is missing.');
  session = await queueInspectionSync(session);
  options.onSession?.(session);

  const network = await Network.getNetworkStateAsync().catch(() => ({
    isConnected: true,
    isInternetReachable: true,
  }));
  const qaOffline = await inspectionQaNetworkOffline();
  if (
    qaOffline ||
    network.isConnected === false ||
    network.isInternetReachable === false
  ) {
    const commands = await listSessionCommands(sessionKey);
    return {
      completed: commands.filter((command) => command.status === 'done').length,
      blocked: commands.filter((command) => command.status === 'blocked').length,
      needsAttention: commands.filter(
        (command) => command.status === 'needs_attention'
      ).length,
      pending: commands.filter((command) => command.status !== 'done').length,
      offline: true,
      session,
    };
  }

  let tokenRefreshes = 0;
  let stop = false;
  while (!stop) {
    session = (await loadSessionByKey(sessionKey)) ?? session;
    const commands = await listSessionCommands(sessionKey);
    const command = nextEligibleCommand(session, commands, new Date());
    if (!command) break;
    const claimed = await claimCommand(command.id);
    if (!claimed) continue;
    try {
      const result = await executeCommand(session, claimed, options);
      session = (await completeCommand(claimed.id, result)) ?? session;
      options.onSession?.(session);
    } catch (cause) {
      if (
        cause instanceof ApiRequestError &&
        cause.status === 404 &&
        (
          claimed.kind === 'upload-evidence' ||
          claimed.kind === 'upload-damage' ||
          // A delete only reaches here when the 404 was NOT damage_not_found —
          // transport treats "already gone" as success — so it is a dead link,
          // which is exactly what the refresh is for.
          claimed.kind === 'delete-damage' ||
          claimed.kind === 'save-fields' ||
          claimed.kind === 'sign-inspection'
        ) &&
        tokenRefreshes === 0
      ) {
        tokenRefreshes += 1;
        await resetInspectionToken(sessionKey);
        session =
          (await deferCommand(claimed.id, {
            status: 'queued',
            errorCode: 'token_refresh',
            error: 'Refreshing the expired inspection session.',
          })) ?? session;
        options.onSession?.(session);
        continue;
      }
      const decision = classifySyncFailure(
        cause,
        claimed.attempts,
        new Date(),
        claimed.refusalAttempts
      );
      session =
        (await deferCommand(claimed.id, {
          status: decision.status,
        errorCode: decision.errorCode,
        error: cause instanceof Error ? cause.message : 'Synchronization failed.',
        nextAttemptAt: decision.nextAttemptAt,
        blockedAuthenticationKey:
          decision.errorCode === 'authentication_required'
            ? options.authenticationKey
            : null,
        reason: decision.reason,
        detail: decision.detail,
        // Only a refusal advances the refusal budget. Anything else resets it,
        // so a week of bad signal cannot spend the allowance a genuine refusal
        // needs while it waits on a dispatcher.
        refusalAttempts:
          decision.status === 'needs_attention' ? claimed.refusalAttempts + 1 : 0,
        })) ?? session;
      options.onSession?.(session);
      stop = decision.stopRun;
    }
  }

  session = (await loadSessionByKey(sessionKey)) ?? session;
  const commands = await listSessionCommands(sessionKey);
  return {
    completed: commands.filter((command) => command.status === 'done').length,
    blocked: commands.filter((command) => command.status === 'blocked').length,
    needsAttention: commands.filter(
      (command) => command.status === 'needs_attention'
    ).length,
    pending: commands.filter((command) => command.status !== 'done').length,
    offline: false,
    session,
  };
}

export function syncInspectionSession(
  sessionKey: string,
  options: InspectionSyncOptions
): Promise<InspectionSyncSummary> {
  const active = activeRuns.get(sessionKey);
  if (active) return active;
  const run = runInspectionSync(sessionKey, options).finally(() => {
    activeRuns.delete(sessionKey);
  });
  activeRuns.set(sessionKey, run);
  return run;
}
