/**
 * Demo mode refuses what the server refuses, in the shape the server refuses it.
 *
 * Split out of `app-provider.tsx` so it is testable. That matters more here than
 * usual: the owner contract runs the Simulator matrix ONCE, after all driver
 * phases are complete, and a demo that cannot produce a refusal is a matrix that
 * silently reports the refusal path as passing.
 *
 * The refusals are thrown as `ApiRequestError` with a machine-readable `reason`,
 * not as a bare `Error`. `classifySyncFailure` softens a refusal only when it can
 * NAME it, so a plain Error classifies as `network_unreachable` and the whole
 * `needs_attention` path stays unreachable in demo.
 */
import {
  transitionWorkflow,
  workflowView,
} from '@billingclerk/shared/mobile/workflow-contract';
import { ApiRequestError } from '@/lib/api-error';
import type { DriverWorkflowCommand, InspectionPhase, MobileLoad } from './types';
import { isVehicleWaived, vehiclesAwaitingInspection } from './vehicle-progress';

/** Which phase gate a command must clear, or null if it clears none. */
export function demoGatedPhase(
  command: DriverWorkflowCommand
): InspectionPhase | null {
  if (command === 'confirm-pickup-inspection') return 'Pickup';
  if (command === 'confirm-delivery-inspection') return 'Delivery';
  return null;
}

/**
 * The load fields a demo command writes, beside the workflow transition itself.
 *
 * Lifted out of `app-provider.tsx` at the 600-line ratchet, and testable here in
 * a way it was not inside a provider closure.
 *
 * The composite branches that were here are gone with the composite itself. Each
 * command owes its own destination's side effects — `start-transit` writes the
 * InTransit status, `complete` writes Delivered — and demo is the only engine
 * the owner-contract Simulator matrix can drive, so a missed side effect shows a
 * load in transit that still reads as Pending.
 */
export function demoWorkflowPatch(
  load: MobileLoad,
  command: DriverWorkflowCommand,
  signedAt: string
): Partial<MobileLoad> {
  const phase = demoGatedPhase(command);
  const inspection =
    phase === 'Pickup'
      ? {
          id: load.inspection?.id ?? `demo-inspection-${load.id}`,
          status: 'PickupSigned',
          pickupSignedAt: signedAt,
          deliverySignedAt: null,
        }
      : phase === 'Delivery'
        ? {
            id: load.inspection?.id ?? `demo-inspection-${load.id}`,
            status: 'Completed',
            pickupSignedAt: load.inspection?.pickupSignedAt ?? signedAt,
            deliverySignedAt: signedAt,
          }
        : load.inspection;
  return {
    ...(command === 'start-transit' ? { status: 'InTransit' } : {}),
    ...(command === 'complete'
      ? { status: 'Delivered', deliveryDate: signedAt }
      : {}),
    ...(phase ? { inspection } : {}),
  };
}

/**
 * The refusal this load would get from the server right now, or null.
 *
 * Mirrors the two gate refusals a queued `confirm-workflow` can actually
 * receive. Without them the demo ran only `transitionWorkflow`, so the
 * four-vehicle fixture — added precisely to exercise the multi-vehicle gate —
 * sailed past pickup with one car signed and demonstrated the OPPOSITE of
 * production.
 */
export function demoWorkflowRefusal(
  load: MobileLoad,
  phase: InspectionPhase
): ApiRequestError | null {
  const awaiting = vehiclesAwaitingInspection(load, phase);
  if (awaiting.length > 0) {
    return new ApiRequestError(
      409,
      `${awaiting.length} vehicle${awaiting.length === 1 ? '' : 's'} still ${awaiting.length === 1 ? 'needs' : 'need'} evidence before this load can advance.`,
      {
        error: 'Complete the vehicle inspection before continuing.',
        reason: 'inspection_missing',
      }
    );
  }
  if (load.vehicles.length > 0 && load.vehicles.every(isVehicleWaived)) {
    return new ApiRequestError(
      409,
      'Every vehicle on this load has been released, so there is nothing to pick up or deliver.',
      {
        error: 'Every vehicle on this load has been waived.',
        reason: 'all_vehicles_waived',
      }
    );
  }
  return null;
}

/**
 * The whole demo workflow engine: what one command does to one load.
 *
 * Lifted out of `app-provider.tsx` when that file crossed the 600-line ceiling.
 * A SPLIT, not a bump — and it belongs here anyway. Demo is the ONLY engine the
 * Simulator matrix can drive, so its fidelity to the server is load-bearing, and
 * a decision sitting inside a `.tsx` provider is one `apps/mobile`'s node-only
 * vitest cannot reach. Beside its own refusals, it is directly assertable.
 *
 * Returns the patch to apply, or THROWS the refusal the server would have sent.
 * The throw shapes matter as much as the answers: `classifyDriverFailure` only
 * softens a refusal it can NAME, so a bare `Error` would classify as
 * `network_unreachable` and leave the entire `needs_attention` path — the one
 * the driver resolves with an explicit Try again — unreachable in the Simulator.
 */
export function runDemoWorkflow(
  load: MobileLoad,
  command: DriverWorkflowCommand,
  options: { vin?: string; vehicleId?: string } | undefined,
  now: string
): Partial<MobileLoad> {
  // One command family, and the demo engine walks the same eight-name map the
  // server does. The two must not diverge.
  const transition = transitionWorkflow(load.workflow.state, command);
  if (!transition.ok) {
    // The SERVER's shape, carrying `actualState` — which is what lets the
    // client tell "someone got there first, so this intent is already
    // satisfied" from a genuine conflict.
    throw new ApiRequestError(
      409,
      // Mirrors the server's prose SHAPE (a raw state name); the driver never
      // sees it because `refusalCopy('invalid_state')` owns the headline.
      `Complete the ${transition.expected} step before continuing.`,
      {
        error: `Complete the ${transition.expected} step before continuing.`,
        reason: 'invalid_state',
        actualState: load.workflow.state,
        expectedState: transition.expected,
      }
    );
  }
  if (command === 'validate-vin') {
    const expectedVin = (
      load.vehicles.find((vehicle) => vehicle.id === options?.vehicleId)?.rawVin ??
      load.vin
    )
      ?.replace(/[\s-]/g, '')
      .toUpperCase();
    const observedVin = options?.vin?.replace(/[\s-]/g, '').toUpperCase();
    if (!expectedVin || observedVin !== expectedVin) {
      throw new ApiRequestError(
        422,
        'The entered VIN does not match the assigned vehicle.',
        {
          error: 'The scanned VIN does not match the assigned vehicle.',
          reason: 'vin_mismatch',
        }
      );
    }
  }
  // The demo has to refuse what the server refuses. Without this it ran only
  // `transitionWorkflow`, so the four-vehicle fixture — added to exercise the
  // multi-vehicle gate — would sail past pickup with one car signed and
  // demonstrate the OPPOSITE of production. A Simulator matrix walking that
  // path proves nothing, which is exactly how the gate's missing satisfying
  // path stayed green through an entire matrix before.
  const phase = demoGatedPhase(command);
  if (phase) {
    const refusal = demoWorkflowRefusal(load, phase);
    if (refusal) throw refusal;
  }
  return {
    workflow: workflowView(
      transition.state,
      command === 'validate-vin'
        ? options?.vehicleId ?? load.vehicles[0]?.id ?? null
        : load.workflow.vehicleId
    ),
    ...demoWorkflowPatch(load, command, now),
  };
}
