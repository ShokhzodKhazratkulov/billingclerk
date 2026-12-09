/**
 * The seam between the two durable queues.
 *
 * `confirm-pickup-inspection` / `confirm-delivery-inspection` are minted per
 * vehicle SESSION and ride the inspection outbox; everything else the driver's
 * workflow needs rides this one. Neither store can see the other, so the two
 * facts that depend on both are resolved HERE and injected downward:
 *
 *  - the CROSS-QUEUE GATE — which loads still owe an unsent confirmation, so
 *    `start-transit` cannot overtake the confirm that must precede it;
 *  - the CHAIN — a confirmation that has landed owes a second command, and §18
 *    item 16 says the driver must not be the one to tap it.
 *
 * This module is the only place that imports both stores, which keeps the
 * contract module pure and both repositories unaware of each other.
 */
import { readStore } from '@/inspection/store';
import type { DriverWorkflowState } from '@billingclerk/shared/mobile/workflow-contract';
import {
  chainedWorkflowCommand,
  chainProtectedDedupeKeys,
  type DriverIntentGates,
} from './driver-outbox-contract';
import {
  ensureIntent,
  mutateDriverOutbox,
  pruneSettledIntents,
} from './driver-outbox';

/**
 * Statuses that mean a confirmation is still going to be attempted.
 *
 * `blocked` is deliberately ABSENT. A blocked confirm will never be sent again
 * without its own recovery, and holding `start-transit` behind it would strand
 * the load on this phone forever. Releasing the gate does not release the load:
 * `workflow-server.ts` re-runs the full pickup evidence gate at `start-transit`
 * (it is explicit that a vehicle added in between "would otherwise leave the
 * yard with no evidence at all"), so the server refuses what it should refuse,
 * and the client's job is only to avoid racing a confirm it is about to send.
 */
const CONFIRM_PENDING_STATUSES = new Set([
  'queued',
  'syncing',
  'retryable',
  'needs_attention',
]);

export interface ConfirmObservation {
  loadId: string;
  phase: 'Pickup' | 'Delivery';
}

/** Which loads owe an unsent confirmation, and which have had one land. */
export async function readConfirmState(): Promise<{
  gates: DriverIntentGates;
  landed: ConfirmObservation[];
}> {
  const store = await readStore();
  const pendingPickup = new Set<string>();
  const pendingDelivery = new Set<string>();
  const landed = new Map<string, ConfirmObservation>();
  for (const command of Object.values(store.commands)) {
    if (command.kind !== 'confirm-workflow') continue;
    const session = store.sessions[command.sessionKey];
    if (!session) continue;
    if (command.supersededAt !== null) continue;
    if (command.status === 'done') {
      landed.set(`${session.loadId}:${session.phase}`, {
        loadId: session.loadId,
        phase: session.phase,
      });
      continue;
    }
    if (!CONFIRM_PENDING_STATUSES.has(command.status)) continue;
    // A confirm the closeout gate is still withholding is not "about to be
    // sent" — nothing is eligible until the driver asserts the stop is closed.
    // Counting it would hold `start-transit` behind a command that, by design,
    // may never be released at all.
    if (session.stopAssertedAt === null) continue;
    if (session.phase === 'Pickup') pendingPickup.add(session.loadId);
    else pendingDelivery.add(session.loadId);
  }
  return {
    gates: {
      pendingPickupConfirmLoadIds: pendingPickup,
      pendingDeliveryConfirmLoadIds: pendingDelivery,
    },
    landed: [...landed.values()],
  };
}

/**
 * Enqueue what each landed confirmation still owes. §18 item 16.
 *
 * IDEMPOTENT twice over, because a relaunch mid-chain must not double-enqueue
 * and a mid-chain crash must not lose the second half:
 *
 *  1. `ensureIntent` reads every generation including `done` ones, so a
 *     `start-transit` already chained is found and nothing is written.
 *  2. `chainedWorkflowCommand` refuses to plan a command the observed load state
 *     proves already applied, which covers the case where the tombstone from (1)
 *     has aged out of the store.
 *
 * A multi-vehicle load has one confirmation per vehicle and only one of them
 * actually advances the load; the rest are refused or retired. This fires on
 * whichever landed and the dedupe makes the others free.
 *
 * COD: the closeout gate runs before the confirmation, so an auto-enqueued
 * `complete` should never meet `cod_unresolved`. If it does, that reason is in
 * `CLEARING_REFUSAL_REASONS` already — the intent goes `needs_attention` with an
 * armed retry and an explicit Try again, never terminal — and the Today card
 * still draws `recover` as the fallback affordance.
 */
export async function chainLandedConfirmations(
  landed: readonly ConfirmObservation[],
  observedState: (loadId: string) => DriverWorkflowState | undefined,
  /** Whether the load is still in the driver's last-known payload. */
  loadIsActive: (loadId: string) => boolean
): Promise<number> {
  // ALWAYS, even with nothing landed: this is the only caller that knows which
  // tombstones a surviving confirm could rebuild, so it is the only place the
  // pruner can be told. Returning early on an empty `landed` would leave the
  // store growing without bound on a phone that never reinstalls.
  await pruneSettledIntents(chainProtectedDedupeKeys(landed));
  if (landed.length === 0) return 0;
  return mutateDriverOutbox((outbox) => {
    let enqueued = 0;
    for (const observation of landed) {
      const command = chainedWorkflowCommand(
        observation.phase,
        observedState(observation.loadId),
        loadIsActive(observation.loadId)
      );
      if (!command) continue;
      const { created } = ensureIntent(outbox, {
        loadId: observation.loadId,
        kind: 'workflow',
        entityKey: command,
        payload: {
          kind: 'workflow',
          value: {
            command,
            workflowCapability: 'driver-workflow-v2',
            vin: null,
            vehicleId: null,
            // Neither `start-transit` nor `complete` is an arrival, so no fix is
            // wanted — asking iOS for one the record has no use for is the
            // behaviour `nextStopAction` already refuses.
            captureLocation: false,
            location: null,
          },
        },
      });
      if (created) enqueued += 1;
    }
    return enqueued;
  });
}
