import "server-only";
import { Prisma } from "@prisma/client";

export type LockedLoadDriver = {
  id: string;
  truckId: string | null;
  trailerId: string | null;
};

/**
 * Global assignment lock prefix. Every path that can snapshot a Driver onto a
 * Load takes all relevant Driver rows first, in id order. Settlement lifecycle
 * writers already begin with Driver; sharing that prefix prevents the cycle
 * `settlement: Driver -> Load` versus `assignment: Load -> Driver`.
 */
export async function lockLoadDriverRowsTx(
  tx: Prisma.TransactionClient,
  orgId: string,
  driverIds: readonly (string | null | undefined)[]
): Promise<LockedLoadDriver[]> {
  const ids = [...new Set(driverIds.filter((id): id is string => !!id))].sort();
  if (ids.length === 0) return [];
  return tx.$queryRaw<LockedLoadDriver[]>(Prisma.sql`
    SELECT "id", "truckId", "trailerId"
    FROM public."Driver"
    WHERE "orgId" = ${orgId} AND "id" IN (${Prisma.join(ids)})
    ORDER BY "id" FOR UPDATE
  `);
}

/** Global P6 lock order for mutations that begin from an existing Load. */
export async function lockOrderThenLoadTx(
  tx: Prisma.TransactionClient,
  orgId: string,
  loadId: string,
  orderId: string | null
): Promise<void> {
  if (orderId) {
    await tx.$queryRaw`
      SELECT id FROM "Order"
      WHERE id = ${orderId} AND "orgId" = ${orgId}
      FOR UPDATE
    `;
  }
  await tx.$queryRaw`
    SELECT id FROM "Load"
    WHERE id = ${loadId} AND "orgId" = ${orgId}
    FOR UPDATE
  `;
}

/** Multi-load form of the canonical Order → Load suffix.
 * Every Order row is locked before any Load row, with both sets sorted, so two
 * Trip releases spanning shared Orders cannot interleave their suffix locks. */
export async function lockOrdersThenLoadsTx(
  tx: Prisma.TransactionClient,
  orgId: string,
  rows: readonly { loadId: string; orderId: string | null }[]
): Promise<void> {
  const orderIds = [...new Set(
    rows.flatMap(({ orderId }) => orderId ? [orderId] : [])
  )].sort();
  const loadIds = [...new Set(rows.map(({ loadId }) => loadId))].sort();
  if (orderIds.length > 0) {
    await tx.$queryRaw(Prisma.sql`
      SELECT id FROM "Order"
      WHERE "orgId" = ${orgId} AND id IN (${Prisma.join(orderIds)})
      ORDER BY id FOR UPDATE
    `);
  }
  if (loadIds.length > 0) {
    await tx.$queryRaw(Prisma.sql`
      SELECT id FROM "Load"
      WHERE "orgId" = ${orgId} AND id IN (${Prisma.join(loadIds)})
      ORDER BY id FOR UPDATE
    `);
  }
}

/** Canonical assignment order: Driver(s) -> Order -> Load. */
export async function lockDriversThenOrderLoadTx(
  tx: Prisma.TransactionClient,
  orgId: string,
  driverIds: readonly (string | null | undefined)[],
  loadId: string,
  orderId: string | null
): Promise<LockedLoadDriver[]> {
  const drivers = await lockLoadDriverRowsTx(tx, orgId, driverIds);
  await lockOrderThenLoadTx(tx, orgId, loadId, orderId);
  return drivers;
}

/** Shared Orders accept only operational Load facts through generic PUT. */
export function sharedOrderMutationBlocked(input: {
  loadCount: number;
  driverIdChanges: boolean;
  financialsPresent: boolean;
  updateData: object;
}): boolean {
  if (input.loadCount <= 1) return false;
  // Equipment is absent deliberately: generic Load writes reject truckId and
  // trailerId because direct-load rigs resolve through the Driver profile.
  const operationalKeys = new Set([
    "status", "pickupDate", "deliveryDate", "distanceMiles", "driverId",
  ]);
  const protectedKeyPresent = Object.entries(input.updateData).some(
    ([key, value]) => value !== undefined && !operationalKeys.has(key)
  );
  return input.driverIdChanges || input.financialsPresent || protectedKeyPresent;
}
