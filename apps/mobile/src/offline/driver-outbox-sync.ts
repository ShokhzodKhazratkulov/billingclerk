/**
 * Draining the driver command outbox.
 *
 * The loop is deliberately the same shape as `inspection/sync.ts`: pick the one
 * eligible intent, claim it (which increments `attempts` BEFORE the request, so
 * a lost response can never be mistaken for an untried command), send it, then
 * settle or defer. Nothing here decides anything — eligibility, classification,
 * absorption and chaining all come from `driver-outbox-contract.ts`, which node
 * asserts directly.
 */
import { withDeadline } from '@/lib/request-deadline';
import * as Network from 'expo-network';
import { ApiRequestError } from '@/lib/api-error';
import { apiRequest } from '@/lib/api';
import { reportCodCollected, submitExpense } from '@/lib/finance';
import {
  loadDelayResponseSchema,
  operationsExceptionResponseSchema,
} from '@/lib/schemas';
import type { WorkflowCommandOptions } from '@/lib/workflow';
import type {
  DriverWorkflowCommand,
  DriverWorkflowState,
} from '@billingclerk/shared/mobile/workflow-contract';
import type { CodOutcomeValue } from '@/lib/schemas';
import {
  actualStateFromDetail,
  classifyDriverFailure,
  nextEligibleIntent,
  workflowCommandOf,
  workflowRefusalOutcome,
  type DriverIntentGates,
} from './driver-outbox-contract';
import { isDriverInputRefusal } from './driver-input-refusal';
import { retireInputRefusal } from './driver-outbox-retirement';
import {
  claimIntent,
  completeIntent,
  deferIntent,
  listDriverIntents,
  recoverInterruptedIntents,
} from './driver-outbox';
import type { DriverIntent } from './driver-outbox-types';

export interface DriverOutboxSyncOptions {
  authenticationKey: string | null;
  isDemo: boolean;
  /**
   * The app's one workflow executor, injected exactly as `inspection/sync.ts`
   * injects it.
   *
   * NOT `sendWorkflowCommand` directly, and that is load-bearing: demo mode
   * intercepts inside `executeWorkflow` (`app-provider.tsx`), walking the same
   * eight-name transition map the server does and raising the same refusals.
   * Reaching past it would give the Simulator matrix — the only engine that can
   * drive this app end to end — a queue whose commands vanish into a network
   * that is not there.
   */
  executeWorkflow: (
    loadId: string,
    command: DriverWorkflowCommand,
    options?: WorkflowCommandOptions
  ) => Promise<void>;
  gates: DriverIntentGates;
  /** The workflow state the loads payload last reported, per load. Advisory. */
  observedState: (loadId: string) => DriverWorkflowState | undefined;
  /** The vehicle the server says this load's workflow is bound to. */
  observedVehicleId: (loadId: string) => string | null | undefined;
}

export interface DriverOutboxSyncSummary {
  completed: number;
  blocked: number;
  needsAttention: number;
  pending: number;
  offline: boolean;
}

let activeRun: Promise<DriverOutboxSyncSummary> | null = null;

/** One drain of this queue. Sized like `SYNC_QUEUE_DEADLINE_MS`; kept local so
 *  the latch below is released even when this function is called outside a
 *  `runSyncQueue` boundary. */
const DRIVER_SYNC_DEADLINE_MS = 120_000;

async function sendIntent(
  intent: DriverIntent,
  options: DriverOutboxSyncOptions
): Promise<void> {
  const payload = intent.payload;
  if (payload.kind === 'workflow') {
    await options.executeWorkflow(intent.loadId as string, payload.value.command, {
      requestId: intent.requestId,
      workflowCapability: payload.value.workflowCapability ?? null,
      ...(payload.value.vin ? { vin: payload.value.vin } : {}),
      ...(payload.value.vehicleId ? { vehicleId: payload.value.vehicleId } : {}),
      // Never re-ask iOS at send time — the stored fix is the one taken where
      // the driver actually was. `captureLocation` stays false for the same
      // reason; see `WorkflowCommandOptions.location`.
      captureLocation: false,
      location: payload.value.location,
    });
    return;
  }
  // Demo has no server to be idempotent against. Settling these locally is what
  // keeps the Simulator matrix able to walk a queued report to `done` instead of
  // parking it on a retry curve forever.
  if (options.isDemo) return;
  if (payload.kind === 'cod-report') {
    await reportCodCollected({
      loadId: intent.loadId as string,
      requestId: intent.requestId,
      amountCents: payload.value.amountCents,
      outcome: payload.value.outcome as CodOutcomeValue,
      collectionStage: payload.value.collectionStage,
      expectedDueCents: payload.value.expectedDueCents,
      paymentInstrument: payload.value.paymentInstrument,
      paymentReference: payload.value.paymentReference,
      collectedAt: payload.value.collectedAt,
      collectedOn: payload.value.collectedOn,
      tripScope: payload.value.tripScope,
      ...(payload.value.note ? { note: payload.value.note } : {}),
    });
    return;
  }
  if (payload.kind === 'expense-claim') {
    await submitExpense({
      requestId: intent.requestId,
      category: payload.value.category as 'fuel' | 'toll' | 'lumper' | 'repair' | 'other',
      amountCents: payload.value.amountCents,
      incurredOn: payload.value.incurredOn,
      ...(intent.loadId ? { loadId: intent.loadId } : {}),
      ...(payload.value.note ? { note: payload.value.note } : {}),
    });
    return;
  }
  if (payload.kind === 'vehicle-missing') {
    await apiRequest(
      '/api/mobile/v1/operations/exceptions',
      operationsExceptionResponseSchema,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code: 'VehicleMissing',
          loadId: intent.loadId,
          requestId: intent.requestId,
          summary: payload.value.summary,
          vehicleId: payload.value.vehicleId,
        }),
      }
    );
    return;
  }
  await apiRequest('/api/tma/delay', loadDelayResponseSchema, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      loadId: intent.loadId,
      reason: payload.value.reason,
      requestId: intent.requestId,
    }),
  });
}

/**
 * Whether a refusal is really this intent's job already done.
 *
 * Only `invalid_state` can be, and only for a workflow intent. Everything else
 * falls through to classification. See `workflowRefusalOutcome` for why
 * "already satisfied" is a claim about the INTENT and not about our request.
 */
function absorbedAsSuccess(
  intent: DriverIntent,
  cause: unknown,
  options: DriverOutboxSyncOptions
): boolean {
  const command = workflowCommandOf(intent);
  if (command === null) return false;
  if (!(cause instanceof ApiRequestError)) return false;
  if (cause.status !== 409 || cause.reason !== 'invalid_state') return false;
  const payload = intent.payload;
  return (
    workflowRefusalOutcome({
      command,
      actualState: actualStateFromDetail(cause.body),
      intendedVehicleId:
        payload.kind === 'workflow' ? payload.value.vehicleId : null,
      observedVehicleId: intent.loadId
        ? options.observedVehicleId(intent.loadId)
        : undefined,
    }) === 'already-satisfied'
  );
}

async function runDriverOutboxSync(
  options: DriverOutboxSyncOptions
): Promise<DriverOutboxSyncSummary> {
  await recoverInterruptedIntents();
  const network = await Network.getNetworkStateAsync().catch(() => ({
    isConnected: true,
    isInternetReachable: true,
  }));
  if (network.isConnected === false || network.isInternetReachable === false) {
    return { ...(await summarize()), offline: true };
  }

  let stop = false;
  // Bounded so a settle path that fails to change status cannot spin. Each pass
  // either settles or defers exactly one intent, so the queue length is the
  // ceiling on useful iterations.
  const budget = (await listDriverIntents()).length + 1;
  for (let pass = 0; pass < budget && !stop; pass += 1) {
    const intents = await listDriverIntents();
    const next = nextEligibleIntent(intents, options.gates, new Date());
    if (!next) break;
    const claimed = await claimIntent(next.id);
    if (!claimed) continue;
    try {
      await sendIntent(claimed, options);
      await completeIntent(claimed.id);
    } catch (cause) {
      if (absorbedAsSuccess(claimed, cause, options)) {
        await completeIntent(claimed.id);
        continue;
      }
      // THE INPUT IS WRONG, not the send. `validate-vin` carries a value a
      // person read off a car, and the server's answer is about that value —
      // nothing about this phone, this radio or this queue has failed. Retire
      // it and let the drain continue in the SAME pass, so every command the
      // driver queued behind it is freed immediately rather than waiting for
      // the next trigger. `continue`, never `stop`: one refused VIN must not
      // end the run for the other loads on this phone.
      if (
        cause instanceof ApiRequestError &&
        isDriverInputRefusal({
          command: workflowCommandOf(claimed),
          status: cause.status,
          reason: cause.reason,
        })
      ) {
        await retireInputRefusal(claimed.id, {
          errorCode: `http_${cause.status}`,
          reason: cause.reason as string,
          error: cause.message,
          detail: cause.body,
        });
        continue;
      }
      const decision = classifyDriverFailure(
        cause,
        claimed.attempts,
        new Date(),
        claimed.refusalAttempts
      );
      await deferIntent(claimed.id, {
        status: decision.status,
        errorCode: decision.errorCode,
        error: cause instanceof Error ? cause.message : 'The command could not be sent.',
        nextAttemptAt: decision.nextAttemptAt,
        blockedAuthenticationKey:
          decision.errorCode === 'authentication_required'
            ? options.authenticationKey
            : null,
        reason: decision.reason,
        detail: decision.detail,
        // Only a refusal spends the refusal budget. A week of bad signal must
        // not exhaust the allowance a genuine refusal needs while it waits on a
        // dispatcher.
        refusalAttempts:
          decision.status === 'needs_attention' ? claimed.refusalAttempts + 1 : 0,
      });
      stop = decision.stopRun;
    }
  }
  return { ...(await summarize()), offline: false };
}

async function summarize(): Promise<DriverOutboxSyncSummary> {
  const intents = (await listDriverIntents()).filter(
    (intent) => intent.supersededAt === null
  );
  return {
    completed: intents.filter((intent) => intent.status === 'done').length,
    blocked: intents.filter((intent) => intent.status === 'blocked').length,
    needsAttention: intents.filter((intent) => intent.status === 'needs_attention')
      .length,
    pending: intents.filter((intent) => intent.status !== 'done').length,
    offline: false,
  };
}

/**
 * Coalesced: a second caller joins the pass already running.
 *
 * AND BOUNDED (F2). Coalescing on a promise that can never settle is how one
 * half-open socket killed this queue for the life of the install: every later
 * trigger — foregrounding, radio flip, the driver's own Sync button — returned
 * the dead promise and did nothing. The run is therefore raced against a
 * deadline, and the LATCH IS RELEASED when it fires, so the next trigger starts
 * a real pass instead of joining a corpse.
 *
 * `activeRun === run` before clearing: on a timeout the abandoned drain is still
 * alive inside `withDeadline`, and a newer pass may already own the latch by the
 * time anything else touches it. Clearing unconditionally would let two passes
 * run at once over one document. `withDeadline` absorbs the abandoned run's
 * eventual rejection, so it cannot surface as an unhandled one.
 */
export function syncDriverOutbox(
  options: DriverOutboxSyncOptions
): Promise<DriverOutboxSyncSummary> {
  if (activeRun) return activeRun;
  const run: Promise<DriverOutboxSyncSummary> = withDeadline(
    DRIVER_SYNC_DEADLINE_MS,
    () => new Error('The stop-command queue stopped responding.'),
    () => runDriverOutboxSync(options)
  ).finally(() => {
    if (activeRun === run) activeRun = null;
  });
  activeRun = run;
  return run;
}
