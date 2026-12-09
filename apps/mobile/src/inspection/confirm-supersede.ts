/**
 * When a queued `confirm-workflow` has already been overtaken by the load.
 *
 * The problem, stated at `sync-contract.ts:29-35`: on a multi-vehicle load each
 * vehicle's session queues its own `confirm-workflow`. They all wait on the
 * evidence gate, one of them wins and advances the load — and every sibling's
 * retry then meets `invalid_state`, which is deliberately excluded from the
 * clearing set because from ahead of the target state no retry can ever succeed.
 * So the sibling goes orange, then red, then terminal, on a load that is
 * perfectly fine. Drivers learn the refusal banner is noise, and A9 is about to
 * use that same banner to report the command recording their PAY.
 *
 * The cure is not another retry rule. It is noticing that the thing the command
 * wanted has already happened.
 *
 * PURE, and the observed state is INJECTED — the sync layer holds sessions and
 * commands, never loads, so the caller reads `load.workflow.state` and passes it
 * in. Same shape as `stopAccountability`, and for the same reason.
 */
import {
  WORKFLOW_TRANSITIONS,
  type DriverWorkflowState,
} from '@billingclerk/shared/mobile/workflow-contract';
import type { InspectionPhase } from './store';

/**
 * The states a load passes through in order, derived from the transition table
 * rather than restated, so this cannot drift from the contract the server
 * enforces.
 *
 * `Cancelled` is ABSENT BY CONSTRUCTION and that is the point. It appears LAST
 * in `DRIVER_WORKFLOW_STATES`, after `Completed`, so any comparison built on
 * that array's index would read a cancelled load as further along than a
 * delivered one and retire every queued confirm on it. A cancelled load is not
 * an advanced load; it is a different question, and one this module refuses to
 * answer.
 */
export const WORKFLOW_PROGRESSION: readonly DriverWorkflowState[] = (() => {
  const byFrom = new Map(
    Object.values(WORKFLOW_TRANSITIONS).map((step) => [step.from, step.to])
  );
  const order: DriverWorkflowState[] = ['Assigned'];
  for (;;) {
    const next = byFrom.get(order[order.length - 1]);
    // Terminates on the last state, and a cycle cannot spin forever because a
    // state already walked stops the walk.
    if (!next || order.includes(next)) break;
    order.push(next);
  }
  return order;
})();

/** The state a confirm for this phase is trying to reach. */
export function confirmTargetState(phase: InspectionPhase): DriverWorkflowState {
  return phase === 'Pickup'
    ? WORKFLOW_TRANSITIONS['confirm-pickup-inspection'].to
    : WORKFLOW_TRANSITIONS['confirm-delivery-inspection'].to;
}

/**
 * Has the load already reached — or passed — what this confirm was for?
 *
 * Answers only on the linear path. An unknown state, or `Cancelled`, returns
 * false: refusing to retire is the safe direction, because a command left
 * queued is a visible nuisance while a command retired in error silently drops
 * a driver's advance.
 */
export function confirmIsSuperseded(
  phase: InspectionPhase,
  observed: DriverWorkflowState | null | undefined
): boolean {
  if (!observed) return false;
  const observedIndex = WORKFLOW_PROGRESSION.indexOf(observed);
  const targetIndex = WORKFLOW_PROGRESSION.indexOf(confirmTargetState(phase));
  if (observedIndex < 0 || targetIndex < 0) return false;
  return observedIndex >= targetIndex;
}
