import "server-only";

import { Prisma } from "@prisma/client";
import { lockDriversThenOrderLoadTx } from "@/lib/p6/load-update-guard";

export const loadUpdateInclude = Prisma.validator<Prisma.LoadInclude>()({
  financials: true,
  driverWorkflow: { select: { id: true, state: true } },
  order: { select: { _count: { select: { loads: true } } } },
});

export type LoadUpdateRow = Prisma.LoadGetPayload<{
  include: typeof loadUpdateInclude;
}>;

export async function readLoadUpdateRowTx(
  tx: Prisma.TransactionClient,
  orgId: string,
  loadId: string
): Promise<LoadUpdateRow | null> {
  return tx.load.findFirst({
    where: { id: loadId, orgId },
    include: loadUpdateInclude,
  });
}

/**
 * Discover without locks, then acquire Driver(s) -> Order -> Load and re-read
 * authoritatively. If another assignment/order move won between discovery and
 * the row locks, abort this attempt: acquiring its newly discovered Driver
 * after Load would recreate the deadlock this protocol removes.
 */
export async function lockAndReadLoadUpdateTx(input: {
  tx: Prisma.TransactionClient;
  orgId: string;
  loadId: string;
  requestedDriverId?: string | null;
  driverCleared: boolean;
}): Promise<
  | { kind: "not-found" }
  | { kind: "assignment-changed" }
  | { kind: "ok"; load: LoadUpdateRow }
> {
  const discovered = await input.tx.load.findFirst({
    where: { id: input.loadId, orgId: input.orgId },
    select: { orderId: true, driverId: true },
  });
  if (!discovered) return { kind: "not-found" };

  const requestedDriverId = input.driverCleared
    ? null
    : (input.requestedDriverId ?? discovered.driverId);
  await lockDriversThenOrderLoadTx(
    input.tx,
    input.orgId,
    [discovered.driverId, requestedDriverId],
    input.loadId,
    discovered.orderId
  );
  const current = await readLoadUpdateRowTx(input.tx, input.orgId, input.loadId);
  if (!current) return { kind: "not-found" };
  if (
    current.driverId !== discovered.driverId ||
    current.orderId !== discovered.orderId
  ) {
    return { kind: "assignment-changed" };
  }
  return { kind: "ok", load: current };
}
