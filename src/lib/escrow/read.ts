import "server-only";
/**
 * Escrow readers (ACC-8). The balance is DERIVED every time from the driver's
 * finalized/paid settlement lines (C-31): a contribution counts once its
 * statement is Finalized or Paid; a void drops it automatically because the
 * settlement's status is the predicate. Drafts never count.
 */
import type { DriverEscrowAccount, Prisma } from "@prisma/client";
import { balanceFromLines } from "./derive";
import { ESCROW_CONTRIBUTION_SOURCE, ESCROW_RELEASE_SOURCE } from "./vocabulary";

const SETTLED = ["Finalized", "Paid"] as const;

export interface EscrowLedgerRow {
  lineId: string;
  settlementId: string;
  statementNumber: number | null;
  periodEnd: Date;
  settlementStatus: string;
  sourceType: string;
  amountCents: number;
  label: string;
}
export interface EscrowSummary {
  account: DriverEscrowAccount | null;
  balanceCents: number;
  contributedCents: number;
  releasedCents: number;
  ledger: EscrowLedgerRow[];
}

export async function readEscrowAccount(tx: Prisma.TransactionClient, orgId: string, driverId: string): Promise<DriverEscrowAccount | null> {
  return tx.driverEscrowAccount.findFirst({ where: { orgId, driverId } });
}

/** Contributions − releases over Finalized/Paid statements only. */
export async function escrowBalance(tx: Prisma.TransactionClient, orgId: string, driverId: string): Promise<{ balanceCents: number; contributedCents: number; releasedCents: number }> {
  const lines = await tx.settlementLine.findMany({
    where: { orgId, sourceType: { in: [ESCROW_CONTRIBUTION_SOURCE, ESCROW_RELEASE_SOURCE] }, settlement: { driverId, orgId, status: { in: [...SETTLED] } } },
    select: { sourceType: true, amountCents: true, waivedAt: true },
  });
  return balanceFromLines(lines.map((l) => ({ sourceType: l.sourceType, amountCents: l.amountCents, waived: l.waivedAt !== null })));
}

export async function escrowSummary(tx: Prisma.TransactionClient, orgId: string, driverId: string): Promise<EscrowSummary> {
  const [account, balance, rows] = await Promise.all([
    readEscrowAccount(tx, orgId, driverId),
    escrowBalance(tx, orgId, driverId),
    tx.settlementLine.findMany({
      where: { orgId, sourceType: { in: [ESCROW_CONTRIBUTION_SOURCE, ESCROW_RELEASE_SOURCE] }, settlement: { driverId, orgId } },
      select: { id: true, settlementId: true, sourceType: true, amountCents: true, label: true, settlement: { select: { statementNumber: true, periodEnd: true, status: true } } },
      orderBy: [{ settlement: { periodEnd: "desc" } }, { createdAt: "desc" }],
      take: 200,
    }),
  ]);
  return {
    account,
    ...balance,
    ledger: rows.map((r) => ({ lineId: r.id, settlementId: r.settlementId, statementNumber: r.settlement.statementNumber, periodEnd: r.settlement.periodEnd, settlementStatus: r.settlement.status, sourceType: r.sourceType ?? "", amountCents: r.amountCents, label: r.label })),
  };
}
