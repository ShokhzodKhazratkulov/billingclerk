import "server-only";

import type { Prisma } from "@prisma/client";
import { isLoadSettled } from "@/lib/load-settlement-guard";
import { readSettledLoadStateTx } from "@/lib/load-settlement-status-server";
import { EARNING_KINDS } from "@/lib/settlement-kinds";
import type { TripWriteFailure } from "./command-store";

const ACTIVE_SETTLEMENT_STATUSES = ["Draft", "Finalized", "Paid"] as const;

function failure(): TripWriteFailure {
  return {
    ok: false,
    code: "load_settled",
    message: "A load on this Trip is already part of driver payroll and cannot change Trip ownership.",
  };
}

export async function settledLoadFailure(
  tx: Prisma.TransactionClient,
  orgId: string,
  loadId: string,
  settledOnSettlementId: string | null
): Promise<TripWriteFailure | null> {
  const state = await readSettledLoadStateTx(tx, orgId, loadId, settledOnSettlementId);
  return isLoadSettled(state) ? failure() : null;
}

/** Defensive re-check for bulk cancellation: a load can enter payroll after it
 * joined a Planning Trip, so cancellation must not bypass the per-load guard. */
export async function settledTripFailure(
  tx: Prisma.TransactionClient,
  orgId: string,
  tripId: string
): Promise<TripWriteFailure | null> {
  const trip = await tx.trip.findFirst({
    where: { id: tripId, orgId },
    select: { settledOnSettlementId: true },
  });
  if (trip?.settledOnSettlementId) return failure();
  const memberships = await tx.tripLoad.findMany({
    where: { orgId, tripId, removedAt: null },
    select: { loadId: true, load: { select: { settledOnSettlementId: true } } },
  });
  if (memberships.some(({ load }) => load.settledOnSettlementId !== null)) return failure();
  const loadIds = memberships.map(({ loadId }) => loadId);
  if (loadIds.length === 0) return null;
  const lineCount = await tx.settlementLine.count({
    where: {
      orgId,
      loadId: { in: loadIds },
      kind: { in: [...EARNING_KINDS] },
      settlement: { status: { in: [...ACTIVE_SETTLEMENT_STATUSES] } },
    },
  });
  return lineCount > 0 ? failure() : null;
}
