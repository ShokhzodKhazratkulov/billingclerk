import type { Prisma } from "@prisma/client";

/** The delegate methods shared by a real PrismaClient and a transaction client. */
export type P6CleanupClient = {
  load: Pick<Prisma.TransactionClient["load"], "findMany" | "deleteMany">;
  order: Pick<Prisma.TransactionClient["order"], "updateMany" | "deleteMany">;
  loadCompensation: Pick<Prisma.TransactionClient["loadCompensation"], "deleteMany">;
  orderFinancials: Pick<Prisma.TransactionClient["orderFinancials"], "deleteMany">;
  financials: Pick<Prisma.TransactionClient["financials"], "deleteMany">;
  vehicle: Pick<Prisma.TransactionClient["vehicle"], "deleteMany">;
};

/**
 * Delete Loads and their P6 normalization mirrors in dependency-safe order.
 *
 * The P6 deferred allocation constraint requires mirrored Orders to be Draft
 * before their money rows are removed. The legacy Financials delete guard then
 * requires LoadCompensation and OrderFinancials to be gone before Financials,
 * while Vehicle.assignedLoadId restricts the final Load delete. Partial
 * cleanup of a multi-Load Order is rejected before mutation: its Order-level
 * money and allocation state cannot be removed without corrupting survivors.
 *
 * When `requestedLoadIds` is omitted, every Load in `orgId` is targeted. An
 * explicit empty list is a no-op. Every read and mutation remains tenant scoped.
 */
export async function deleteLoadsWithP6Mirrors(
  prismaClient: P6CleanupClient,
  orgId: string,
  requestedLoadIds?: readonly string[]
): Promise<void> {
  if (requestedLoadIds?.length === 0) return;

  const requestedIds = requestedLoadIds ? [...requestedLoadIds] : undefined;
  const loads = await prismaClient.load.findMany({
    where: requestedIds ? { orgId, id: { in: requestedIds } } : { orgId },
    select: { id: true, orderId: true },
  });
  // Treat the tenant-scoped read as authoritative: requested IDs that do not
  // belong to this org (or no longer exist) must never reach a mutation filter.
  const loadIds = loads.map((load) => load.id);
  if (loadIds.length === 0) return;

  const orderIds = [
    ...new Set(loads.map((load) => load.orderId).filter((id): id is string => id !== null)),
  ];

  if (orderIds.length > 0) {
    const survivingLoads = await prismaClient.load.findMany({
      where: { orgId, orderId: { in: orderIds }, id: { notIn: loadIds } },
      select: { id: true, orderId: true },
    });
    if (survivingLoads.length > 0) {
      const sharedOrderIds = [...new Set(survivingLoads.map((load) => load.orderId))]
        .filter((id): id is string => id !== null)
        .sort();
      throw new Error(
        `P6 cleanup refused partial deletion for shared Order(s): ${sharedOrderIds.join(", ")}`
      );
    }

    await prismaClient.order.updateMany({
      where: { orgId, id: { in: orderIds } },
      data: { allocationStatus: "Draft" },
    });
  }
  await prismaClient.loadCompensation.deleteMany({
    where: { orgId, loadId: { in: loadIds } },
  });
  if (orderIds.length > 0) {
    await prismaClient.orderFinancials.deleteMany({
      where: { orgId, orderId: { in: orderIds } },
    });
  }
  await prismaClient.financials.deleteMany({
    where: { orgId, loadId: { in: loadIds } },
  });
  if (orderIds.length > 0) {
    await prismaClient.vehicle.deleteMany({
      where: { orgId, orderId: { in: orderIds } },
    });
  }
  await prismaClient.load.deleteMany({
    where: { orgId, id: { in: loadIds } },
  });

  if (orderIds.length === 0) return;
  await prismaClient.order.deleteMany({
    where: { orgId, id: { in: orderIds } },
  });
}
