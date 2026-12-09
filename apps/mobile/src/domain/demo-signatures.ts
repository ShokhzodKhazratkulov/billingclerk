/**
 * Demo-mode signature bookkeeping.
 *
 * Pure, and split out of `app-provider.tsx` at the 600-LOC ratchet — which is
 * the better home anyway, because this is exactly the kind of logic that is
 * invisible until a Simulator run walks into it.
 *
 * WHY IT EXISTS. Demo mode enforces the real multi-vehicle gate: it refuses to
 * advance a load while a vehicle is still owed. That gate asks
 * `isVehicleSigned`, which reads `load.inspections` — the SERVER's projection.
 * A demo signature that writes nothing there leaves the second vehicle owed
 * forever, so the refusal it produces can never clear. The one-shot Simulator
 * matrix would then walk the refusal path into a dead end and report the state
 * as unreachable, which is the same shape of blind spot that let a
 * coordinate-drift defect ship through an entirely green matrix.
 */
import type {
  InspectionPhase,
  MobileInspectionSummary,
  MobileLoad,
} from './types';

/**
 * The inspection rows for a load after recording one signature.
 *
 * Updates the matching vehicle's row when there is one, appends otherwise.
 * `vehicleId` may be null on a legacy single-VIN load, and `isVehicleSigned`
 * already credits a null-vehicle row to the only vehicle there is, so null is
 * carried through rather than special-cased.
 */
export function withDemoSignature(
  existing: readonly MobileInspectionSummary[],
  input: {
    loadId: string;
    vehicleId: string | null;
    phase: InspectionPhase;
    at: string;
  }
): MobileInspectionSummary[] {
  const sign = (row: MobileInspectionSummary): MobileInspectionSummary =>
    input.phase === 'Pickup'
      ? { ...row, pickupSignedAt: input.at }
      : { ...row, deliverySignedAt: input.at };

  const match = existing.find((row) => row.vehicleId === input.vehicleId);
  if (match) {
    return existing.map((row) =>
      row.vehicleId === input.vehicleId ? sign(row) : row
    );
  }
  return [
    ...existing,
    sign({
      id: `demo-inspection-${input.loadId}-${input.vehicleId ?? 'legacy'}`,
      status: 'Signed',
      vehicleId: input.vehicleId,
      pickupSignedAt: null,
      deliverySignedAt: null,
    }),
  ];
}

/**
 * The demo override map after recording one signature.
 *
 * Takes the CURRENT fixture load rather than reading it, so the caller's state
 * updater stays a pure function of its inputs and cannot capture a stale demo
 * role from an enclosing closure.
 *
 * Returns the map unchanged when the load is unknown — a demo signature for a
 * load that is not in the fixture is a no-op, not an invented row.
 */
export function withDemoSignatureOverride(
  previous: Record<string, Partial<MobileLoad>>,
  load: MobileLoad | undefined,
  input: {
    loadId: string;
    vehicleId: string | null;
    phase: InspectionPhase;
    at: string;
  }
): Record<string, Partial<MobileLoad>> {
  if (!load) return previous;
  const inspections = withDemoSignature(
    previous[input.loadId]?.inspections ?? load.inspections ?? [],
    input
  );
  return {
    ...previous,
    [input.loadId]: { ...previous[input.loadId], inspections },
  };
}
