/** Truck, trailer and Trip together identify the rig this evidence belongs to. */
export interface PtiDraftEquipment {
  truckId: string | null;
  trailerId: string | null;
  tripId: string | null;
}

export function samePtiDraftEquipment(left: PtiDraftEquipment, right: PtiDraftEquipment): boolean {
  return left.truckId === right.truckId && left.trailerId === right.trailerId && left.tripId === right.tripId;
}

/** A route naming a rig must never expose another rig's draft while replacing it. */
export function requestedPtiEquipmentChanged(
  draft: PtiDraftEquipment | null,
  requestedId: string | undefined,
  options: readonly (PtiDraftEquipment & { id: string })[] | null,
): boolean {
  if (!draft || !requestedId || !options) return false;
  const requested = options.find((option) => option.id === requestedId);
  return !requested || !samePtiDraftEquipment(draft, requested);
}
