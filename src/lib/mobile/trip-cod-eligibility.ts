import type { CollectionStage } from '../collection-method';
/**
 * Whether one active Trip movement is the load's final pickup or delivery.
 *
 * This module is intentionally client-safe: the native app and the locked
 * server command use the same predicate, with no Prisma or Node imports. The
 * caller supplies only active (not removed) movements from one Trip.
 */
export function isFinalLoadDeliveryMovement(input: {
  stage?: CollectionStage;
  movementId: string;
  loadId: string;
  movements: readonly {
    id: string;
    loadId: string;
    status: string;
  }[];
}): boolean {
  const candidate = input.movements.find(
    (movement) =>
      movement.id === input.movementId && movement.loadId === input.loadId
  );
  const stage = input.stage ?? 'Delivery';
  if (!candidate || (stage === 'Pickup' ? candidate.status !== 'Planned' : candidate.status !== 'PickedUp')) return false;

  return input.movements.every(
    (movement) =>
      movement.loadId !== input.loadId ||
      movement.id === input.movementId ||
      (stage === 'Pickup' ? ['PickedUp', 'OnDeck', 'Delivered'].includes(movement.status) : movement.status === 'Delivered')
  );
}
