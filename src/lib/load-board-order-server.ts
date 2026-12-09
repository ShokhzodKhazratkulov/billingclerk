import "server-only";

import { Prisma } from "@prisma/client";
import { takeAdvisoryXactLock } from "@/lib/advisory-lock";
import { addDaysUTC, parseDateDayStrict, toDayStringUTC } from "@/lib/date-utils";
import type { BoardPositionUpdate, BoardStateExpectation } from "@/lib/load-board-order";
import { lockLoadDriverRowsTx } from "@/lib/p6/load-update-guard";

export class BoardPositionScopeError extends Error {
  constructor() {
    super("One or more loads were not found");
    this.name = "BoardPositionScopeError";
  }
}

export class BoardPositionStaleError extends Error {
  readonly code = "BOARD_STALE";
  constructor() {
    super("The dispatch board changed in another session. Refreshed data is required before retrying.");
    this.name = "BoardPositionStaleError";
  }
}

type LockedBoardRow = {
  id: string;
  orderId: string | null;
  boardPosition: number | null;
  driverId: string | null;
  pickupDate: Date | null;
};

type BoardCell = {
  driverId: string | null;
  pickupDay: string;
};

type BoardTargetPatch = {
  id: string;
  driverId?: string | null;
  pickupDay?: string | null;
};

const owns = (value: object, key: string) => Object.prototype.hasOwnProperty.call(value, key);

function cellKey(cell: BoardCell): string {
  return `${cell.driverId ?? "unassigned"}|${cell.pickupDay}`;
}

function boardMoveCells(
  expected: BoardStateExpectation[],
  target: BoardTargetPatch
): BoardCell[] {
  const active = expected.find(({ id }) => id === target.id);
  if (!active) throw new BoardPositionStaleError();
  const cells = new Map<string, BoardCell>();
  for (const row of expected) {
    if (!row.pickupDay) continue;
    if (!parseDateDayStrict(row.pickupDay)) throw new BoardPositionStaleError();
    const cell = { driverId: row.driverId, pickupDay: row.pickupDay };
    cells.set(cellKey(cell), cell);
  }
  const targetDay = owns(target, "pickupDay") ? target.pickupDay : active.pickupDay;
  const targetDriver = owns(target, "driverId") ? (target.driverId ?? null) : active.driverId;
  if (targetDay) {
    if (!parseDateDayStrict(targetDay)) throw new BoardPositionStaleError();
    const cell = { driverId: targetDriver, pickupDay: targetDay };
    cells.set(cellKey(cell), cell);
  }
  return [...cells.values()].sort((a, b) => cellKey(a).localeCompare(cellKey(b)));
}

function rowCellKey(row: LockedBoardRow): string | null {
  return row.pickupDate
    ? cellKey({ driverId: row.driverId, pickupDay: toDayStringUTC(row.pickupDate) })
    : null;
}

/** A new/missing card in either affected cell means the browser planned from a stale list. */
export function assertExpectedBoardCellMembership(
  rows: LockedBoardRow[],
  expected: BoardStateExpectation[],
  cells: BoardCell[]
): void {
  const affected = new Set(cells.map(cellKey));
  const actualIds = rows
    .filter((row) => {
      const key = rowCellKey(row);
      return key != null && affected.has(key);
    })
    .map(({ id }) => id)
    .sort();
  const expectedIds = expected
    .filter((row) => row.pickupDay != null && affected.has(cellKey({
      driverId: row.driverId,
      pickupDay: row.pickupDay,
    })))
    .map(({ id }) => id)
    .sort();
  if (actualIds.join("|") !== expectedIds.join("|")) {
    throw new BoardPositionStaleError();
  }
}

/**
 * Lock Orders/Loads first (the same order as ordinary Load PUT), then acquire
 * the logical cells and re-read membership. Acquiring the advisory lock first
 * would invert the ordinary writer's row-lock -> trigger-advisory order and can
 * deadlock. The post-advisory re-read catches any create/move that won the race;
 * an ingress that starts later waits in the DB trigger until this move commits.
 */
export async function lockBoardMoveRows(
  tx: Prisma.TransactionClient,
  orgId: string,
  expected: BoardStateExpectation[],
  target: BoardTargetPatch
): Promise<LockedBoardRow[]> {
  const ids = expected.map(({ id }) => id);
  const uniqueIds = [...new Set(ids)].sort();
  if (uniqueIds.length !== ids.length || uniqueIds.length === 0) {
    throw new BoardPositionScopeError();
  }
  const cells = boardMoveCells(expected, target);
  const cellWhere = cells.map((cell) => {
    const start = parseDateDayStrict(cell.pickupDay);
    if (!start) throw new BoardPositionStaleError();
    return {
      driverId: cell.driverId,
      pickupDate: { gte: start, lt: addDaysUTC(start, 1) },
    };
  });
  // This first read is only a lock-set discovery snapshot. It is deliberately
  // re-run after cell serialization before any write is allowed.
  const tentativeCellRows = cellWhere.length > 0 ? await tx.load.findMany({
    // Load.status is required; Cancelled rows are omitted by the Dispatch client.
    // prisma-not-ok: non-nullable Load.status; excluding Cancelled is intentional.
    where: { orgId, status: { not: "Cancelled" }, OR: cellWhere },
    select: {
      id: true,
      orderId: true,
      boardPosition: true,
      driverId: true,
      pickupDate: true,
    },
  }) : [];
  const lockIds = [...new Set([...uniqueIds, ...tentativeCellRows.map(({ id }) => id)])].sort();
  const scoped = await tx.load.findMany({
    where: { orgId, id: { in: lockIds } },
    select: { id: true, orderId: true, driverId: true },
  });
  if (uniqueIds.some((id) => !scoped.some((row) => row.id === id))) {
    throw new BoardPositionScopeError();
  }

  // Driver is the global first lock for every assignment/move writer. Include
  // both the authoritative discovery rows and the requested target; stale
  // client ids cannot authorize a write, but locking them in stable order keeps
  // the later Order/Load acquisition compatible with settlement finalization.
  await lockLoadDriverRowsTx(tx, orgId, [
    ...scoped.map(({ driverId }) => driverId),
    ...tentativeCellRows.map(({ driverId }) => driverId),
    ...expected.map(({ driverId }) => driverId),
    ...(owns(target, "driverId") ? [target.driverId] : []),
  ]);

  const orderIds = [...new Set(scoped.map(({ orderId }) => orderId).filter(
    (id): id is string => id != null
  ))].sort();
  if (orderIds.length > 0) {
    await tx.$queryRaw(Prisma.sql`
      SELECT id FROM "Order"
      WHERE "orgId" = ${orgId} AND id IN (${Prisma.join(orderIds)})
      ORDER BY id FOR UPDATE
    `);
  }
  await tx.$queryRaw(Prisma.sql`
    SELECT id FROM "Load"
    WHERE "orgId" = ${orgId} AND id IN (${Prisma.join(lockIds)})
    ORDER BY id FOR UPDATE
  `);

  for (const cell of cells) {
    await takeAdvisoryXactLock(
      tx,
      `dispatch-board:${orgId}:${cellKey(cell)}`
    );
  }

  const currentCellRows = cellWhere.length > 0 ? await tx.load.findMany({
    // prisma-not-ok: Load.status is required; see the discovery query above.
    where: { orgId, status: { not: "Cancelled" }, OR: cellWhere },
    select: {
      id: true,
      orderId: true,
      boardPosition: true,
      driverId: true,
      pickupDate: true,
    },
  }) : [];
  // A row that entered/left while the lock set was being discovered makes the
  // browser snapshot stale. Abort instead of expanding the row-lock set after
  // advisory acquisition (which would recreate an order inversion).
  assertExpectedBoardCellMembership(currentCellRows, expected, cells);

  const locked = await tx.load.findMany({
    where: { orgId, id: { in: uniqueIds } },
    select: {
      id: true,
      orderId: true,
      boardPosition: true,
      driverId: true,
      pickupDate: true,
    },
  });
  if (locked.length !== uniqueIds.length) throw new BoardPositionScopeError();
  const discoveredOrderByLoad = new Map(
    scoped.map((row) => [row.id, row.orderId] as const)
  );
  if (locked.some((row) => discoveredOrderByLoad.get(row.id) !== row.orderId)) {
    // Do not expand the Order lock set after holding Load rows. A compatibility
    // writer that changed the relation won the race; abort so the caller can
    // refetch instead of reintroducing Order <-> Load lock inversion.
    throw new BoardPositionStaleError();
  }
  return locked;
}

export function assertExpectedBoardState(
  rows: LockedBoardRow[],
  expected: BoardStateExpectation[]
): void {
  const expectedById = new Map(expected.map((row) => [row.id, row]));
  if (rows.length !== expected.length) throw new BoardPositionStaleError();
  for (const row of rows) {
    const snapshot = expectedById.get(row.id);
    const pickupDay = row.pickupDate ? toDayStringUTC(row.pickupDate) : null;
    if (
      !snapshot ||
      snapshot.position !== row.boardPosition ||
      snapshot.driverId !== row.driverId ||
      snapshot.pickupDay !== pickupDay
    ) {
      throw new BoardPositionStaleError();
    }
  }
}

/**
 * Positions are a complete permutation inside each resulting affected cell.
 * Never persist client gaps/duplicates and then fall back to incidental row age.
 */
export function assertContiguousBoardPositionPlan(
  positions: BoardPositionUpdate[],
  expected: BoardStateExpectation[],
  target: BoardTargetPatch
): void {
  const positionById = new Map(positions.map((row) => [row.id, row.position]));
  if (positionById.size !== expected.length) throw new BoardPositionStaleError();
  const cells = new Set(boardMoveCells(expected, target).map(cellKey));
  const groups = new Map<string, number[]>();
  for (const row of expected) {
    const position = positionById.get(row.id);
    if (position == null) throw new BoardPositionStaleError();
    const isActive = row.id === target.id;
    const driverId = isActive && owns(target, "driverId")
      ? target.driverId ?? null
      : row.driverId;
    const pickupDay = isActive && owns(target, "pickupDay")
      ? target.pickupDay ?? null
      : row.pickupDay;
    if (!pickupDay) throw new BoardPositionStaleError();
    const key = cellKey({ driverId, pickupDay });
    if (!cells.has(key)) throw new BoardPositionStaleError();
    const group = groups.get(key) ?? [];
    group.push(position);
    groups.set(key, group);
  }
  for (const values of groups.values()) {
    const sorted = [...values].sort((a, b) => a - b);
    if (sorted.some((value, index) => value !== index + 1)) {
      throw new BoardPositionStaleError();
    }
  }
}

/** Validate the complete batch before any position write, then persist in-org. */
export async function writeBoardPositions(
  tx: Prisma.TransactionClient,
  orgId: string,
  positions: BoardPositionUpdate[]
): Promise<void> {
  if (positions.length === 0) return;
  const ids = positions.map(({ id }) => id);
  const scoped = await tx.load.findMany({
    where: { orgId, id: { in: ids } },
    select: { id: true },
  });
  if (scoped.length !== ids.length) throw new BoardPositionScopeError();
  // Callers acquire every affected Order/Load lock before entering this writer.
  for (const item of [...positions].sort((a, b) => a.id.localeCompare(b.id))) {
    const result = await tx.load.updateMany({
      where: { id: item.id, orgId },
      data: { boardPosition: item.position },
    });
    if (result.count !== 1) throw new BoardPositionScopeError();
  }
}
