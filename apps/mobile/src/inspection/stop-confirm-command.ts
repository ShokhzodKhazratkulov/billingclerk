import type { DriverWorkflowCommand } from '@billingclerk/shared/mobile/workflow-contract';
import type { InspectionPhase } from '@/domain/types';

/**
 * The command that advances a load once its stop is closed out.
 *
 * The LEGACY pair, deliberately, and this is the one place that decides it.
 *
 * `complete-pickup` / `complete-delivery` are rejected by this repo's own
 * server: `workflow-server.ts` validates `z.enum(DRIVER_WORKFLOW_COMMANDS)` —
 * the eight legacy names — and no composite executor exists anywhere in `src/`.
 * Sending one would 400, and `classifySyncFailure` maps a 400 to `blocked` with
 * `nextAttemptAt: null`, terminal for the life of the install, because the only
 * revival path requires `http_409`/`http_422`. The A9 back-fill releases
 * pre-upgrade drivers' queued confirms, so shipping the composite would have
 * turned their working money command into a permanent corpse — the exact
 * population the migration was written to protect.
 *
 * The composite ships WITH its server half — schema, executor, the `complete`
 * side effects and the replay-success path — as one slice, or not at all.
 *
 * Two callers now: the outbox, which sends this for a queued `confirm-workflow`,
 * and the Stop Closeout, which sends it in the foreground for a stop this
 * device holds no session for. One mapping, so the two can never disagree about
 * which command a phase advances with.
 */
export function stopConfirmCommand(phase: InspectionPhase): DriverWorkflowCommand {
  return phase === 'Pickup'
    ? 'confirm-pickup-inspection'
    : 'confirm-delivery-inspection';
}
