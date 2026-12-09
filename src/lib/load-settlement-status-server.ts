import "server-only";

import type { Prisma } from "@prisma/client";
import type { SettledLoadState } from "./load-settlement-guard";
import { EARNING_KINDS } from "./settlement-kinds";

const ACTIVE_SETTLEMENT_STATUSES = ["Draft", "Finalized", "Paid"] as const;

/** One authoritative tenant-scoped read for every server-side load edit guard. */
export async function readSettledLoadStateTx(
  tx: Prisma.TransactionClient,
  orgId: string,
  loadId: string,
  settledOnSettlementId: string | null
): Promise<SettledLoadState> {
  const [settlementLineCount, settledTripMembershipCount] = await Promise.all([
    tx.settlementLine.count({
      where: {
        orgId,
        loadId,
        kind: { in: [...EARNING_KINDS] },
        settlement: { status: { in: [...ACTIVE_SETTLEMENT_STATUSES] } },
      },
    }),
    tx.tripLoad.count({
      where: {
        orgId,
        loadId,
        removedAt: null,
        // prisma-not-ok: settledOnSettlementId is nullable; non-null is the settled signal.
        trip: { settledOnSettlementId: { not: null } },
      },
    }),
  ]);
  return {
    settledOnSettlementId,
    hasLoadSettlementLine: settlementLineCount > 0,
    hasSettledTripMembership: settledTripMembershipCount > 0,
  };
}
