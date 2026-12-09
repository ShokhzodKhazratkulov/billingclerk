import type { MobileLoad } from './types';

/**
 * One authority for "which loads count, and in what order".
 *
 * Cancelled work is neither active nor completed. Treating it as active
 * inflated counters, pay, and COD; treating it as completed would overstate
 * delivery. Both are operational falsehoods, so the distinction lives here
 * rather than being re-derived per screen.
 *
 * Zero server imports (C-8): screens and the Today model both consume this.
 */
const DELIVERED = 'Delivered';
const CANCELLED = 'Cancelled';
const IN_TRANSIT_STATUSES = new Set([
  'InTransit',
  'DeliveryArrived',
  'DeliveryInspected',
]);

export function isCancelledLoad(load: Pick<MobileLoad, 'status'>): boolean {
  return load.status === CANCELLED;
}

/** Delivered is complete. Cancelled is NOT — it never happened. */
export function isCompletedLoad(load: Pick<MobileLoad, 'status'>): boolean {
  return load.status === DELIVERED;
}

export function isActiveLoad(load: Pick<MobileLoad, 'status'>): boolean {
  return !isCompletedLoad(load) && !isCancelledLoad(load);
}

/**
 * The schedule fields any driver work record carries — the full loads payload
 * and the /work direct-work payload both satisfy it, so route order is computed
 * by ONE function whichever list the queue was built from.
 */
export type ScheduledWork = Pick<
  MobileLoad,
  'status' | 'pickupDate' | 'deliveryDate' | 'promisedDeliveryDate'
>;

/**
 * When the driver's next physical action on this load is due.
 *
 * Before transit that is the pickup appointment; once the freight is aboard it
 * is the delivery appointment. Returns null when the load carries no usable
 * date, so those sort last instead of pretending to be urgent.
 */
export function nextActionDueAt(load: ScheduledWork): number | null {
  const candidates = IN_TRANSIT_STATUSES.has(load.status)
    ? [load.deliveryDate, load.promisedDeliveryDate]
    : [load.pickupDate, load.deliveryDate, load.promisedDeliveryDate];

  for (const candidate of candidates) {
    if (!candidate) continue;
    const parsed = Date.parse(candidate);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

/**
 * Active loads in the order the driver will physically work them.
 *
 * Never trust arrival order from the API: the previous implementation used
 * `activeLoads[0]`, so "next stop" followed list position rather than the
 * schedule. Undated loads keep their relative order at the end.
 */
export function inRouteOrder<T extends ScheduledWork>(
  work: readonly T[]
): T[] {
  return work
    .map((load, index) => ({ load, index, dueAt: nextActionDueAt(load) }))
    .sort((left, right) => {
      if (left.dueAt === right.dueAt) return left.index - right.index;
      if (left.dueAt === null) return 1;
      if (right.dueAt === null) return -1;
      return left.dueAt - right.dueAt;
    })
    .map((entry) => entry.load);
}

export function activeLoadsInRouteOrder(
  loads: readonly MobileLoad[]
): MobileLoad[] {
  return inRouteOrder(loads.filter(isActiveLoad));
}

export function completedLoads(loads: readonly MobileLoad[]): MobileLoad[] {
  return loads.filter(isCompletedLoad);
}
