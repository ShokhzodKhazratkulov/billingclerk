import 'server-only';
import type { Prisma } from '@prisma/client';
import type { MobileContext } from './mobile/context';
import { PTI_PAGE_SIZE, readPtiPages } from './pti-pages';
import { parsePtiOperationContext } from './pti-operation-context';
import { getPtiOperationTasks } from './pti-operation-tasks';
import { getPtiSettings } from './pti-settings';
import { assignedPtiEquipment } from './pti-equipment';

/** Missing original rigs and already-passed pickup events need an office decision. */
export async function listPtiOperationReviews(orgId: string, tx: Prisma.TransactionClient) {
  const where = { orgId, ptiOperationContext: { path: ['version'], equals: 1 } };
  const [loads, stops] = await Promise.all([
    readPtiPages((afterId) => tx.loadWorkflow.findMany({ where: { ...where, ...(afterId ? { id: { gt: afterId } } : {}) }, select: { id: true, ptiOperationContext: true }, orderBy: { id: 'asc' }, take: PTI_PAGE_SIZE })),
    readPtiPages((afterId) => tx.tripStop.findMany({ where: { ...where, ...(afterId ? { id: { gt: afterId } } : {}) }, select: { id: true, ptiOperationContext: true }, orderBy: { id: 'asc' }, take: PTI_PAGE_SIZE })),
  ]);
  const drivers = new Set([...loads, ...stops].flatMap((row) => {
    const context = parsePtiOperationContext(row.ptiOperationContext);
    return [context?.beforeLoading, context?.afterUnloading].flatMap((phase) => phase?.required ? [phase.driverId] : []);
  }));
  const { policy } = await getPtiSettings(tx, orgId);
  const reviews = [];
  for (const driverId of drivers) {
    const actor: MobileContext = { orgId, driverId, userId: '', email: '', role: 'driver' };
    const driver = await tx.driver.findFirst({ where: { orgId, id: driverId }, select: { name: true } });
    const tasks = await getPtiOperationTasks(actor, await assignedPtiEquipment(actor, tx), policy, tx);
    for (const task of tasks.filter((candidate) => candidate.officeExceptionRequired)) {
      const truck = task.truckId ? await tx.truck.findFirst({ where: { orgId, id: task.truckId }, select: { unitNumber: true } }) : null;
      reviews.push({ id: task.occurrenceKey, driverId, driverName: driver?.name ?? 'Driver', truckId: task.truckId, trailerId: task.trailerId, equipmentLabel: truck ? `Truck ${truck.unitNumber}` : 'Rig was not assigned', label: task.label, context: { purpose: task.purpose, operation: task.operation } });
    }
  }
  return reviews;
}
