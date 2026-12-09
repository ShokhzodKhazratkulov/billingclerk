/** Drain the tenant-scoped native Trip command outbox. */
import * as Network from 'expo-network';
import { mobileTripExecutionReceiptSchema } from '@billingclerk/shared/mobile/trip-execution-contract';
import { apiRequestWithDeadline } from '@/lib/api';
import {
  classifyTripExecutionFailure,
  isLiveTripIntent,
  nextEligibleTripIntent,
  receiptMatchesIntent,
  TripReceiptMismatchError,
  type TripExecutionGates,
} from './trip-outbox-contract';
import {
  claimTripIntent,
  completeTripIntent,
  deferTripIntent,
  listTripIntents,
  pruneSettledTripIntents,
  recoverInterruptedTripIntents,
} from './trip-outbox';
import type {
  TripExecutionIntent,
  TripOutboxScope,
} from './trip-outbox-types';

export interface TripOutboxSyncOptions {
  scope: TripOutboxScope;
  authenticationKey: string | null;
  gates: TripExecutionGates;
}

export interface TripOutboxSyncSummary {
  completed: number;
  blocked: number;
  needsAttention: number;
  pending: number;
  offline: boolean;
}

const activeRuns = new Map<string, Promise<TripOutboxSyncSummary>>();

async function sendTripIntent(intent: TripExecutionIntent) {
  const body = {
    command: intent.command,
    ...(intent.workflowCapability ? { workflowCapability: intent.workflowCapability } : {}),
    requestId: intent.requestId,
    expectedVersion: intent.expectedVersion,
    deviceId: intent.deviceId,
    clientTimestamp: intent.clientTimestamp,
    ...(intent.location
      ? { location: { lat: intent.location.lat, lng: intent.location.lng } }
      : {}),
    ...(intent.stopId ? { stopId: intent.stopId } : {}),
    ...(intent.movementId ? { movementId: intent.movementId } : {}),
  };
  const receipt = await apiRequestWithDeadline(
    `/api/trips/${encodeURIComponent(intent.tripId)}/execute`,
    mobileTripExecutionReceiptSchema,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }
  );
  if (!receiptMatchesIntent(receipt, intent)) {
    throw new TripReceiptMismatchError();
  }
  return receipt;
}

async function summarize(
  scope: TripOutboxScope
): Promise<Omit<TripOutboxSyncSummary, 'offline'>> {
  const intents = await listTripIntents(scope);
  const live = intents.filter(isLiveTripIntent);
  return {
    completed: live.filter((intent) => intent.status === 'done').length,
    blocked: live.filter((intent) => intent.status === 'blocked').length,
    needsAttention: live.filter(
      (intent) => intent.status === 'needs_attention'
    ).length,
    pending: live.filter((intent) => intent.status !== 'done').length,
  };
}

async function runTripOutboxSync(
  options: TripOutboxSyncOptions
): Promise<TripOutboxSyncSummary> {
  await pruneSettledTripIntents(options.scope);
  await recoverInterruptedTripIntents(options.scope);
  const network = await Network.getNetworkStateAsync().catch(() => ({
    isConnected: true,
    isInternetReachable: true,
  }));
  if (network.isConnected === false || network.isInternetReachable === false) {
    return { ...(await summarize(options.scope)), offline: true };
  }

  let completed = 0;
  let stop = false;
  const budget = (await listTripIntents(options.scope)).length + 1;
  for (let pass = 0; pass < budget && !stop; pass += 1) {
    const intents = await listTripIntents(options.scope);
    const next = nextEligibleTripIntent(intents, options.gates, new Date());
    if (!next) break;
    const claimed = await claimTripIntent(options.scope, next.id);
    if (!claimed) continue;
    try {
      const receipt = await sendTripIntent(claimed);
      await completeTripIntent(options.scope, claimed.id, receipt);
      completed += 1;
    } catch (cause) {
      const decision = classifyTripExecutionFailure(
        cause,
        claimed.attempts,
        claimed.refusalAttempts,
        new Date()
      );
      await deferTripIntent(options.scope, claimed.id, {
        status: decision.status,
        nextAttemptAt: decision.nextAttemptAt,
        errorCode: decision.errorCode,
        error:
          cause instanceof Error
            ? cause.message
            : 'The Trip action could not be sent.',
        reason: decision.reason,
        detail: decision.detail,
        refusalAttempts:
          decision.status === 'needs_attention'
            ? claimed.refusalAttempts + 1
            : 0,
        blockedAuthenticationKey:
          decision.errorCode === 'authentication_required'
            ? options.authenticationKey
            : null,
      });
      stop = decision.stopRun;
    }
  }
  const summary = await summarize(options.scope);
  return { ...summary, completed, offline: false };
}

export function syncTripOutbox(
  options: TripOutboxSyncOptions
): Promise<TripOutboxSyncSummary> {
  const runKey = `${options.scope.orgId}\u0000${options.scope.userId}`;
  const active = activeRuns.get(runKey);
  if (active) return active;
  const run = runTripOutboxSync(options).finally(() => {
    if (activeRuns.get(runKey) === run) activeRuns.delete(runKey);
  });
  activeRuns.set(runKey, run);
  return run;
}
