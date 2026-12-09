import "server-only";

import type { Prisma } from "@prisma/client";
import { settleCarryForward } from "./money";
import { totalsFor } from "./settlement";
import { isEarningKind } from "./settlement-kinds";

type SettlementResponseLine = {
  id?: string;
  kind: string;
  loadId?: string | null;
  label?: string | null;
  amountCents: number;
  waivedAt?: Date | null;
  sourceType?: string | null;
  sourceSnapshot?: unknown;
  createdAt?: Date | null;
};

function lineBasisDate(line: SettlementResponseLine): number | null {
  const snapshot = line.sourceSnapshot;
  if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) return null;
  const basisDate = (snapshot as Record<string, unknown>).basisDate;
  if (typeof basisDate !== "string") return null;
  const parsed = new Date(basisDate);
  return Number.isNaN(parsed.getTime()) ? null : parsed.getTime();
}

function settlementLineGroup(line: SettlementResponseLine): number {
  // Earnings first. New load-pay rows have sourceSnapshot.basisDate and sort by
  // the immutable Draft snapshot; legacy load rows without a snapshot still stay
  // with earnings, after dated rows. Non-load proposal/deduction lines are
  // deliberately placed after load earnings so a statement reads earn → withhold.
  if (line.kind === "load") return lineBasisDate(line) == null ? 1 : 0;
  // Every other EARNING kind (trip, escrow-release) stays in the earnings
  // block, after dated load rows — never among the withholdings (review #7).
  if (isEarningKind(line.kind)) return 1;
  return 2;
}

function nonLoadRank(line: SettlementResponseLine): number {
  if (line.sourceType === "plan") return 0;
  if (line.sourceType === "recurring") return 1;
  if (line.sourceType === "cod") return 2;
  if (line.sourceType === "claim") return 3;
  if (line.sourceType === "manual") return 4;
  return 5;
}

export function sortSettlementResponseLines<T extends SettlementResponseLine>(lines: readonly T[]): T[] {
  return [...lines].sort((a, b) => {
    const groupDiff = settlementLineGroup(a) - settlementLineGroup(b);
    if (groupDiff !== 0) return groupDiff;
    if (settlementLineGroup(a) === 0) {
      const dateDiff = (lineBasisDate(a) ?? 0) - (lineBasisDate(b) ?? 0);
      if (dateDiff !== 0) return dateDiff;
    }
    if (settlementLineGroup(a) === 2) {
      const rankDiff = nonLoadRank(a) - nonLoadRank(b);
      if (rankDiff !== 0) return rankDiff;
    }
    return (
      (a.loadId ?? "").localeCompare(b.loadId ?? "") ||
      (a.createdAt?.getTime() ?? 0) - (b.createdAt?.getTime() ?? 0) ||
      (a.id ?? "").localeCompare(b.id ?? "") ||
      (a.label ?? "").localeCompare(b.label ?? "")
    );
  });
}

export function settlementResponse<T extends {
  lines: SettlementResponseLine[];
  ledgerVersion?: number | null;
  payoutCents?: number;
}>(row: T) {
  const lines = sortSettlementResponseLines(row.lines);
  const totals = totalsFor(lines);
  return {
    ...row,
    lines,
    ...totals,
    netPayCents: totals.payableCents,
    payableCents: row.ledgerVersion === 1 ? row.payoutCents! : totals.payableCents,
  };
}

export interface SettlementPeriodBlocker {
  id: string;
  status: string;
  periodStart: Date;
  periodEnd: Date;
}

export function settlementPeriodBlockerJson(blocker: SettlementPeriodBlocker) {
  return {
    settlementId: blocker.id,
    status: blocker.status,
    periodStart: blocker.periodStart.toISOString(),
    periodEnd: blocker.periodEnd.toISOString(),
  };
}

export type FinalizePeriodIssue =
  | { kind: "overlap"; blocker: SettlementPeriodBlocker }
  | { kind: "earlier-draft"; blocker: SettlementPeriodBlocker };

export interface FinalizeLedgerValues {
  openingBalanceCents: number;
  payoutCents: number;
  closingBalanceCents: number;
  /** Non-null when an earlier statement was safely inserted before an already
   * immutable zero-balance chain. Kept for the critical audit receipt. */
  insertedBefore: SettlementPeriodBlocker | null;
}

export type PrepareFinalizeLedgerResult =
  | FinalizeLedgerValues
  | { orderBlocker: SettlementPeriodBlocker };

export async function validateFinalizePeriod(
  tx: Prisma.TransactionClient,
  current: { id: string; orgId: string; driverId: string; periodStart: Date; periodEnd: Date }
): Promise<FinalizePeriodIssue | null> {
  const overlapping = await tx.settlement.findFirst({
    where: {
      orgId: current.orgId,
      driverId: current.driverId,
      id: { not: current.id }, // prisma-not-ok: id is a non-nullable primary key
      status: { not: "Voided" }, // prisma-not-ok: status is non-nullable
      periodStart: { lte: current.periodEnd },
      periodEnd: { gte: current.periodStart },
    },
    select: { id: true, status: true, periodStart: true, periodEnd: true },
  });
  if (overlapping) return { kind: "overlap", blocker: overlapping };
  const earlierDraft = await tx.settlement.findFirst({
    where: {
      orgId: current.orgId,
      driverId: current.driverId,
      id: { not: current.id }, // prisma-not-ok: id is a non-nullable primary key
      status: "Draft",
      periodEnd: { lt: current.periodStart },
    },
    orderBy: [{ periodEnd: "desc" }, { createdAt: "desc" }, { id: "desc" }],
    select: { id: true, status: true, periodStart: true, periodEnd: true },
  });
  return earlierDraft ? { kind: "earlier-draft", blocker: earlierDraft } : null;
}

/**
 * The TRUE concurrency serialization point for finalize is the Driver row
 * `FOR UPDATE` lock taken in src/app/api/settlements/route.ts (~line 340),
 * BEFORE this function is ever called — that lock is what makes two concurrent
 * finalizes for the same driver queue instead of both reading the same
 * previous-ledger snapshot. The `FOR UPDATE` on the previous-Settlement row
 * below is defense-in-depth only (belt-and-suspenders against a caller that
 * forgets the Driver lock); do NOT remove the Driver lock believing this one
 * covers it — it doesn't serialize across drivers or callers that skip it.
 */
export async function prepareFinalizeLedger(
  tx: Prisma.TransactionClient,
  current: {
    orgId: string;
    driverId: string;
    periodStart: Date;
    periodEnd: Date;
    lines: Array<{ kind: string; amountCents: number; waivedAt?: Date | null }>;
  }
): Promise<PrepareFinalizeLedgerResult> {
  const ledgerRows = await tx.$queryRaw<Array<{
    id: string;
    status: string;
    periodStart: Date;
    ledgerVersion: number | null;
    openingBalanceCents: number;
    closingBalanceCents: number;
    periodEnd: Date;
  }>>`
    SELECT id, status, "periodStart", "ledgerVersion", "openingBalanceCents", "closingBalanceCents", "periodEnd" FROM "Settlement"
    WHERE "orgId" = ${current.orgId}
      AND "driverId" = ${current.driverId}
      AND status IN ('Finalized', 'Paid')
    ORDER BY "periodEnd" ASC, "createdAt" ASC, id ASC
    FOR UPDATE`;

  const datedRows = ledgerRows.filter(
    (row) => row.periodStart instanceof Date && row.periodEnd instanceof Date
  );
  const overlapping = datedRows.find(
    (row) => row.periodStart <= current.periodEnd && row.periodEnd >= current.periodStart
  );
  if (overlapping) {
    return {
      orderBlocker: {
        id: overlapping.id,
        status: overlapping.status,
        periodStart: overlapping.periodStart,
        periodEnd: overlapping.periodEnd,
      },
    };
  }

  const previous = datedRows
    .filter((row) => row.periodEnd < current.periodStart)
    .at(-1);
  const laterRows = datedRows.filter((row) => row.periodStart > current.periodEnd);
  const openingBalanceCents = previous?.ledgerVersion === 1 && Number.isInteger(previous.closingBalanceCents)
    ? previous.closingBalanceCents
    : 0;
  const values = {
    openingBalanceCents,
    ...settleCarryForward(openingBalanceCents, totalsFor(current.lines).payableCents),
  };

  if (laterRows.length === 0) {
    return { ...values, insertedBefore: null };
  }

  // A statement may be inserted before immutable Finalized/Paid history only
  // when it provably cannot change a single downstream balance: the inserted
  // statement closes at zero and every later v1 snapshot opens and closes at
  // zero. This is the measured Shako recovery shape. Any debt, legacy row, or
  // non-zero downstream snapshot stays blocked; we never rewrite paid history.
  const downstreamIsBalanceNeutral =
    values.closingBalanceCents === 0 &&
    laterRows.every(
      (row) =>
        row.ledgerVersion === 1 &&
        row.openingBalanceCents === 0 &&
        row.closingBalanceCents === 0
    );
  const insertedBefore = laterRows[0];
  if (!downstreamIsBalanceNeutral) {
    return {
      orderBlocker: {
        id: insertedBefore.id,
        status: insertedBefore.status,
        periodStart: insertedBefore.periodStart,
        periodEnd: insertedBefore.periodEnd,
      },
    };
  }
  return {
    ...values,
    insertedBefore: {
      id: insertedBefore.id,
      status: insertedBefore.status,
      periodStart: insertedBefore.periodStart,
      periodEnd: insertedBefore.periodEnd,
    },
  };
}

export async function hasLaterLedgerDependency(
  tx: Prisma.TransactionClient,
  current: { id: string; orgId: string; driverId: string; periodEnd: Date }
): Promise<boolean> {
  const row = await tx.settlement.findFirst({
    where: {
      orgId: current.orgId,
      driverId: current.driverId,
      id: { not: current.id }, // prisma-not-ok: id is a non-nullable primary key
      ledgerVersion: 1,
      status: { in: ["Finalized", "Paid"] },
      periodEnd: { gt: current.periodEnd },
    },
    select: { id: true },
  });
  return row != null;
}
