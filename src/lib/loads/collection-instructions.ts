import 'server-only';
import type { Prisma } from '@prisma/client';
import { isDriverCollectionMethod } from '@/lib/collection-method';

export class CollectionInstructionError extends Error {}
const KEYS = ['driverId', 'paymentMethod', 'collectionAmountCents', 'collectionPayer', 'collectionInstrument'] as const;
type Instructions = { driverId?: string | null; paymentMethod: string; collectionAmountCents?: number | null; collectionPayer?: string | null; collectionInstrument?: string | null };

/** Caller already holds the Load lock shared with reporting and physical work. */
export async function assertCollectionInstructionsEditableTx(
  tx: Prisma.TransactionClient,
  orgId: string,
  current: Instructions & { id: string; status: string; driverWorkflow?: { state: string } | null },
  patch: Partial<Instructions>,
  grossChanged = false,
): Promise<void> {
  const next = { ...current, ...patch };
  const changes = KEYS.some((key) => Object.hasOwn(patch, key) && (patch[key] ?? null) !== (current[key] ?? null));
  const changesLegacyDue = grossChanged && current.paymentMethod === 'COD' && current.collectionAmountCents == null;
  if (!changes && !changesLegacyDue) return;
  if (next.paymentMethod === 'COP' && next.collectionAmountCents == null) throw new CollectionInstructionError('Enter the amount to collect at pickup.');
  if (!isDriverCollectionMethod(current.paymentMethod) && !isDriverCollectionMethod(next.paymentMethod)) return;
  if (current.status !== 'Pending' || (current.driverWorkflow && current.driverWorkflow.state !== 'Assigned')) {
    throw new CollectionInstructionError('Collection instructions are locked after work starts. Reconcile the obligation with the office before changing it.');
  }
  const [report, movement] = await Promise.all([
    tx.codCollection.findFirst({ where: { orgId, loadId: current.id }, select: { loadId: true } }),
    // prisma-not-ok: VehicleMovement.status is required and defaults Planned.
    tx.vehicleMovement.findFirst({ where: { orgId, loadId: current.id, removedAt: null, OR: [{ status: { not: 'Planned' } }, { pickupStop: { status: { in: ['Arrived', 'Working', 'Completed'] } } }] }, select: { id: true } }),
  ]);
  if (report || movement) throw new CollectionInstructionError('A collection report or active stop already exists. Preserve its original obligation and reconcile with the office.');
}
