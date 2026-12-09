import 'server-only';
import type { Prisma } from '@prisma/client';
import type { MobileContext } from './mobile/context';
import type { MobilePtiEquipmentOption } from './mobile/pti-contract';
import type { PtiPolicy } from './pti-policy-contract';
import { readPtiOccurrence } from './pti-policy';
import { PTI_PAGE_SIZE, readPtiPages } from './pti-pages';
import { parsePtiOperationContext, type PtiOperationPhaseSnapshot } from './pti-operation-context';
import { assignedPtiEquipment } from './pti-equipment';
import { getPtiSettings } from './pti-settings';

export interface PtiOperationTask {
  purpose: 'beforeLoading' | 'afterUnloading';
  operation: { kind: 'load' | 'tripStop'; id: string };
  equipmentId: string | null;
  tripId?: string;
  label: string;
  inspectionId: string | null;
  locationRequired: boolean;
  required: boolean;
  officeExceptionRequired: boolean;
  occurrenceKey: string;
  truckId: string | null;
  trailerId: string | null;
}
type TaskRig = Pick<MobilePtiEquipmentOption, 'id' | 'truckId' | 'trailerId' | 'tripId'>;
type Candidate = { snapshot: PtiOperationPhaseSnapshot; purpose: PtiOperationTask['purpose']; operation: PtiOperationTask['operation']; tripId?: string; label: string; pickedUp: boolean; currentDriverId: string | null; currentRig: { truckId: string | null; trailerId: string | null } };

/** Original event snapshots survive completion and reassignment; current rig is never a substitute. */
export async function getPtiOperationTasks(actor: MobileContext, equipment: TaskRig[], policy: PtiPolicy, tx: Prisma.TransactionClient): Promise<PtiOperationTask[]> {
  if (!actor.driverId) return [];
  const contextOwner = { OR: [{ ptiOperationContext: { path: ['beforeLoading', 'driverId'], equals: actor.driverId } }, { ptiOperationContext: { path: ['afterUnloading', 'driverId'], equals: actor.driverId } }] };
  const [loads, stops] = await Promise.all([
    readPtiPages((afterId) => tx.loadWorkflow.findMany({ where: { orgId: actor.orgId, ...contextOwner, ...(afterId ? { id: { gt: afterId } } : {}) }, select: { id: true, loadId: true, ptiOperationContext: true, inTransitAt: true, load: { select: { orderId: true, driverId: true, driver: { select: { truckId: true, trailerId: true } } } } }, orderBy: { id: 'asc' }, take: PTI_PAGE_SIZE })),
    readPtiPages((afterId) => tx.tripStop.findMany({ where: { orgId: actor.orgId, ...contextOwner, ...(afterId ? { id: { gt: afterId } } : {}) }, select: { id: true, name: true, tripId: true, ptiOperationContext: true, trip: { select: { driverId: true, truckId: true, trailerId: true } }, pickupMovements: { where: { removedAt: null }, select: { pickedUpAt: true } } }, orderBy: { id: 'asc' }, take: PTI_PAGE_SIZE })),
  ]);
  const candidates: Candidate[] = [];
  for (const load of loads) {
    const context = parsePtiOperationContext(load.ptiOperationContext);
    for (const purpose of ['beforeLoading', 'afterUnloading'] as const) {
      const snapshot = context?.[purpose];
      if (snapshot?.required && snapshot.driverId === actor.driverId) candidates.push({ snapshot, purpose, operation: { kind: 'load', id: load.loadId }, label: load.load.orderId ?? 'Load', pickedUp: Boolean(load.inTransitAt), currentDriverId: load.load.driverId, currentRig: load.load.driver ?? { truckId: null, trailerId: null } });
    }
  }
  for (const stop of stops) {
    const context = parsePtiOperationContext(stop.ptiOperationContext);
    for (const purpose of ['beforeLoading', 'afterUnloading'] as const) {
      const snapshot = context?.[purpose];
      if (snapshot?.required && snapshot.driverId === actor.driverId) candidates.push({ snapshot, purpose, operation: { kind: 'tripStop', id: stop.id }, tripId: stop.tripId, label: stop.name, pickedUp: stop.pickupMovements.some((movement) => Boolean(movement.pickedUpAt)), currentDriverId: stop.trip.driverId, currentRig: stop.trip });
    }
  }
  const tasks: PtiOperationTask[] = [];
  for (const candidate of candidates) {
    const { snapshot } = candidate;
    const provisional = !snapshot.truckId && candidate.purpose === 'beforeLoading' && !candidate.pickedUp && candidate.currentDriverId === actor.driverId;
    const option = snapshot.truckId
      ? equipment.find((row) => row.truckId === snapshot.truckId && row.trailerId === snapshot.trailerId)
      : provisional ? equipment.find((row) => candidate.currentRig.truckId ? row.truckId === candidate.currentRig.truckId && row.trailerId === candidate.currentRig.trailerId : candidate.operation.kind === 'load' ? row.tripId === null : row.tripId === candidate.tripId) : undefined;
    const truckId = snapshot.truckId ?? (provisional ? option?.truckId ?? null : null);
    const trailerId = snapshot.truckId ? snapshot.trailerId : provisional ? option?.trailerId ?? null : snapshot.trailerId;
    // A missing original rig keeps a durable task, with an office-only resolution.
    const occurrence = await readPtiOccurrence(actor, { truckId: truckId ?? '', trailerId }, { ...policy, timeZone: snapshot.timeZone }, new Date(snapshot.eventAt), candidate, tx);
    const exception = await tx.ptiPolicyException.findUnique({ where: { orgId_occurrenceKey: { orgId: actor.orgId, occurrenceKey: occurrence.occurrenceKey } }, select: { id: true } });
    if (exception || (occurrence.inspectionId && !occurrence.locationRequired)) continue;
    tasks.push({ purpose: candidate.purpose, operation: candidate.operation, ...(candidate.tripId ? { tripId: candidate.tripId } : {}), equipmentId: option?.id ?? null, label: candidate.label, inspectionId: occurrence.inspectionId, locationRequired: occurrence.locationRequired, required: true, officeExceptionRequired: !option || !truckId || (candidate.purpose === 'beforeLoading' && candidate.pickedUp), occurrenceKey: occurrence.occurrenceKey, truckId, trailerId });
  }
  return tasks;
}

/** Closeout owes every snapshotted driver's work, even after a driver transfer. */
export async function getRequiredPtiTripTasks(tx: Prisma.TransactionClient, orgId: string, tripId: string): Promise<PtiOperationTask[]> {
  const stops = await readPtiPages((afterId) => tx.tripStop.findMany({ where: { orgId, tripId, ...(afterId ? { id: { gt: afterId } } : {}) }, select: { id: true, ptiOperationContext: true }, orderBy: { id: 'asc' }, take: PTI_PAGE_SIZE }));
  const drivers = new Set(stops.flatMap((stop) => {
    const context = parsePtiOperationContext(stop.ptiOperationContext);
    return [context?.beforeLoading, context?.afterUnloading].flatMap((phase) => phase?.required ? [phase.driverId] : []);
  }));
  const { policy } = await getPtiSettings(tx, orgId);
  const tasks: PtiOperationTask[] = [];
  for (const driverId of drivers) {
    const actor: MobileContext = { orgId, driverId, userId: '', email: '', role: 'driver' };
    tasks.push(...(await getPtiOperationTasks(actor, await assignedPtiEquipment(actor, tx), policy, tx)).filter((task) => task.tripId === tripId));
  }
  return tasks;
}
