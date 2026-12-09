import 'server-only';
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import type { MobileContext } from './mobile/context';
import { getPtiSettings, takePtiSettingsLock } from './pti-settings';
import { ptiPolicyPeriod, ptiPolicySchema } from './pti-policy-contract';

export type PtiOperation = { kind: 'load' | 'tripStop'; id: string };
export type PtiOperationPhase = 'beforeLoading' | 'afterUnloading';
const phaseSchema = z.object({
  driverId: z.string().min(1), truckId: z.string().min(1).nullable(), trailerId: z.string().min(1).nullable(),
  eventAt: z.string().datetime(), policyVersion: z.number().int().positive(), required: z.boolean(), timeZone: ptiPolicySchema.shape.timeZone,
}).strict();
const contextSchema = z.object({ version: z.literal(1), beforeLoading: phaseSchema.optional(), afterUnloading: phaseSchema.optional() }).strict();
export type PtiOperationPhaseSnapshot = z.infer<typeof phaseSchema>;
export type PtiOperationContext = z.infer<typeof contextSchema>;
export function parsePtiOperationContext(value: unknown): PtiOperationContext | null {
  if (value === null || value === undefined) return null;
  const parsed = contextSchema.safeParse(value);
  if (!parsed.success) throw new Error('Saved rig inspection operation context is invalid');
  return parsed.data;
}

export async function readPtiOperation(operation: PtiOperation, orgId: string, tx: Prisma.TransactionClient) {
  if (operation.kind === 'load') {
    const row = await tx.loadWorkflow.findFirst({ where: { orgId, loadId: operation.id }, select: { ptiOperationContext: true, pickupArrivedAt: true, inTransitAt: true, load: { select: { driverId: true } } } });
    if (!row) return null;
    const driver = row.load.driverId ? await tx.driver.findFirst({ where: { orgId, id: row.load.driverId }, select: { truckId: true, trailerId: true } }) : null;
    return { context: parsePtiOperationContext(row.ptiOperationContext), driverId: row.load.driverId, truckId: driver?.truckId ?? null, trailerId: driver?.trailerId ?? null, arrivedAt: row.pickupArrivedAt, hasPickup: true, pickedUpAt: row.inTransitAt };
  }
  const row = await tx.tripStop.findFirst({ where: { orgId, id: operation.id }, select: { ptiOperationContext: true, actualArrivalAt: true, trip: { select: { driverId: true, truckId: true, trailerId: true } }, pickupMovements: { where: { removedAt: null }, select: { pickedUpAt: true }, orderBy: { pickedUpAt: 'asc' } } } });
  return row ? { context: parsePtiOperationContext(row.ptiOperationContext), driverId: row.trip.driverId, truckId: row.trip.truckId, trailerId: row.trip.trailerId, arrivedAt: row.actualArrivalAt, hasPickup: row.pickupMovements.length > 0, pickedUpAt: row.pickupMovements.find((movement) => movement.pickedUpAt)?.pickedUpAt ?? null } : null;
}

/** Caller owns Driver/work locks and persists this value in the same transaction. */
export async function capturePtiOperationPhase(actor: Pick<MobileContext, 'orgId' | 'driverId'>, input: { operation: PtiOperation; phase: PtiOperationPhase; eventAt: Date; context: unknown }, tx: Prisma.TransactionClient): Promise<Prisma.InputJsonValue> {
  const context = parsePtiOperationContext(input.context) ?? { version: 1 as const };
  const existing = context[input.phase];
  if (existing && (input.phase !== 'beforeLoading' || existing.truckId)) return context;
  // Pre-deployment work has no arrival snapshot: do not create retroactive debt.
  if (input.phase === 'afterUnloading' && !context.beforeLoading) return context;
  await takePtiSettingsLock(tx, actor.orgId);
  const { policy } = await getPtiSettings(tx, actor.orgId);
  const operation = await readPtiOperation(input.operation, actor.orgId, tx);
  if (!actor.driverId || !operation || operation.driverId !== actor.driverId) throw new Error('Rig inspection operation assignment changed');
  const rig = { truckId: operation.truckId, trailerId: operation.trailerId };
  if (existing) {
    // The only mutable binding is a provisional arrival with no rig and no pickup.
    if (operation.pickedUpAt || existing.driverId !== actor.driverId || !rig.truckId) return context;
    return { ...context, beforeLoading: { ...existing, ...rig } };
  }
  const original = input.phase === 'afterUnloading' ? context.beforeLoading : null;
  return { ...context, [input.phase]: {
    driverId: original?.driverId ?? actor.driverId,
    truckId: original ? original.truckId : rig.truckId,
    trailerId: original ? original.trailerId : rig.trailerId,
    eventAt: input.eventAt.toISOString(), policyVersion: policy.version,
    required: policy.requirement === 'required' && policy[input.phase] && (input.phase !== 'beforeLoading' || operation.hasPickup) && ptiPolicyPeriod(policy, input.eventAt).day >= policy.effectiveDate,
    timeZone: policy.timeZone,
  } };
}

/** A provisional pickup may bind only while that original driver's pickup is open. */
export async function bindPtiBeforeLoadingRig(actor: MobileContext, operation: PtiOperation, tx: Prisma.TransactionClient): Promise<void> {
  const current = await readPtiOperation(operation, actor.orgId, tx);
  if (!current || current.context?.beforeLoading?.truckId || !current.arrivedAt || current.pickedUpAt) return;
  if (current.driverId !== actor.driverId || (current.context?.beforeLoading && current.context.beforeLoading.driverId !== actor.driverId)) return;
  const context = await capturePtiOperationPhase(actor, { operation, phase: 'beforeLoading', eventAt: current.context?.beforeLoading ? new Date(current.context.beforeLoading.eventAt) : current.arrivedAt, context: current.context }, tx);
  if (operation.kind === 'load') await tx.loadWorkflow.update({ where: { loadId: operation.id }, data: { ptiOperationContext: context } });
  else await tx.tripStop.update({ where: { id: operation.id }, data: { ptiOperationContext: context } });
}

/** TMA pickup records a rig anchor without inventing a stop-arrival event. */
export async function recordPtiDirectPickup(actor: MobileContext, loadId: string, eventAt: Date, tx: Prisma.TransactionClient): Promise<void> {
  if (!actor.driverId) return;
  await takePtiSettingsLock(tx, actor.orgId);
  const workflow = await tx.loadWorkflow.upsert({ where: { loadId }, create: { orgId: actor.orgId, loadId, driverId: actor.driverId, state: 'Assigned' }, update: { driverId: actor.driverId }, select: { ptiOperationContext: true } });
  const context = await capturePtiOperationPhase(actor, { operation: { kind: 'load', id: loadId }, phase: 'beforeLoading', eventAt, context: workflow.ptiOperationContext }, tx);
  await tx.loadWorkflow.update({ where: { loadId }, data: { state: 'InTransit', inTransitAt: eventAt, ptiOperationContext: context } });
}

/** Every delivery front door preserves the same post-unloading obligation. */
export async function recordPtiDirectDelivery(actor: MobileContext, loadId: string, eventAt: Date, tx: Prisma.TransactionClient): Promise<void> {
  if (!actor.driverId) return;
  await takePtiSettingsLock(tx, actor.orgId);
  const workflow = await tx.loadWorkflow.findFirst({ where: { orgId: actor.orgId, loadId }, select: { ptiOperationContext: true } });
  if (!workflow) return;
  const current = parsePtiOperationContext(workflow.ptiOperationContext);
  const context = current?.beforeLoading ? await capturePtiOperationPhase(actor, { operation: { kind: 'load', id: loadId }, phase: 'afterUnloading', eventAt, context: current }, tx) : null;
  await tx.loadWorkflow.update({ where: { loadId }, data: { state: 'Completed', completedAt: eventAt, ...(context ? { ptiOperationContext: context } : {}) } });
}
