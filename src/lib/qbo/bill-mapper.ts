import { MoneyError, roundCents, toDollars } from "@/lib/money";
import {
  computePayable,
  grossPay,
  type SettlementLineKind,
  type SettlementStatus,
} from "@/lib/settlement";
import { isEarningKind } from "@/lib/settlement-kinds";
import { HAULSPAN_IDENTITY } from "@/brand/identity";

export interface BillLine {
  kind: SettlementLineKind;
  label: string;
  amountCents: number;
  category?: string | null;
  waived?: boolean;
  /** Human-searchable TMS source identity for earning lines. */
  reference?: string | null;
}

interface BillSettlementBase {
  id: string;
  driverId: string;
  status: string;
  statementNumber: number | null;
  payrollId: string | null;
  periodStart: Date;
  periodEnd: Date;
}

/** A v1 Bill cannot be mapped unless its frozen payout ledger is present. */
export type BillSettlement = BillSettlementBase & (
  | {
      ledgerVersion: 1;
      openingBalanceCents: number;
      payoutCents: number;
    }
  | {
      ledgerVersion?: null;
      openingBalanceCents?: never;
      payoutCents?: never;
    }
);

/** The one cents→QBO-dollars boundary for settlement Bills. */
export function centsToQboAmount(cents: number): number {
  return toDollars(cents);
}

/** Deterministic, realm-unique, ≤21-character Bill DocNumber. */
export function billDocNumber(
  settlement: Pick<BillSettlement, "id" | "statementNumber">
): string {
  return `S${settlement.statementNumber ?? 0}-${settlement.id.slice(-12)}`;
}

function toQboDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

const QBO_EARNING_REFERENCE_MAX = 700;

function earningReference(lines: readonly BillLine[]): string | null {
  const unique = [...new Set(lines
    .filter((line) => isEarningKind(line.kind))
    .map((line) => line.reference?.trim())
    .filter((value): value is string => !!value))];
  if (unique.length === 0) return null;
  const joined = unique.join("; ");
  return joined.length <= QBO_EARNING_REFERENCE_MAX
    ? joined
    : `${joined.slice(0, QBO_EARNING_REFERENCE_MAX - 1)}…`;
}

/** Pure mapper. Itemized Bill total must equal the frozen cash payout. */
export function mapSettlementToBill(
  settlement: BillSettlement,
  lines: BillLine[],
  vendorRef: string,
  accountRef: string,
  classRef?: string | null
): Record<string, unknown> {
  const netPayable = computePayable(lines);
  const payout = settlement.ledgerVersion === 1 ? settlement.payoutCents : netPayable;
  const account = { value: accountRef };
  const classDetail = classRef ? { ClassRef: { value: classRef } } : {};
  const references = earningReference(lines);
  const billLines: Array<Record<string, unknown>> = [{
    DetailType: "AccountBasedExpenseLineDetail",
    Amount: centsToQboAmount(grossPay(lines)),
    Description: [
      `Driver pay — statement #${settlement.statementNumber ?? "?"} (${settlement.payrollId ?? "?"})`,
      references,
    ].filter(Boolean).join(" · "),
    AccountBasedExpenseLineDetail: { AccountRef: account, ...classDetail },
  }];
  for (const line of lines) {
    // Skip EVERY earning kind, not just "load": the single aggregate positive
    // line above is `grossPay(lines)`, which already sums all of them. A new
    // earning kind falling through to this loop would be posted a SECOND time,
    // as a negative — and the mappedCents guard below could not detect it,
    // because payout derives from the same computePayable.
    if (isEarningKind(line.kind) || line.waived) continue;
    // COD policy `off` produces cod-collected lines pre-zeroed (spec §3.2 "off =
    // zero change on deploy") — skip the $0 line so the mapped Bill is byte-
    // identical to pre-PR2 behavior. A nonzero cod-collected line still maps.
    if (line.kind === "cod-collected" && line.amountCents === 0) continue;
    billLines.push({
      DetailType: "AccountBasedExpenseLineDetail",
      Amount: centsToQboAmount(-line.amountCents),
      Description: line.category ? `${line.label} · ${line.category}` : line.label,
      AccountBasedExpenseLineDetail: { AccountRef: account, ...classDetail },
    });
  }
  if (settlement.ledgerVersion === 1 && settlement.openingBalanceCents) {
    billLines.push({
      DetailType: "AccountBasedExpenseLineDetail",
      Amount: centsToQboAmount(settlement.openingBalanceCents),
      Description: "Previous settlement balance",
      AccountBasedExpenseLineDetail: { AccountRef: account, ...classDetail },
    });
  }
  const mappedCents = billLines.reduce(
    (sum, line) => sum + roundCents(Number(line.Amount) * 100),
    0
  );
  if (mappedCents !== payout) {
    throw new MoneyError(
      `mapSettlementToBill: Bill lines total ${mappedCents}¢ != payout ${payout}¢ for settlement ${settlement.id}`
    );
  }
  return {
    VendorRef: { value: vendorRef },
    DocNumber: billDocNumber(settlement),
    TxnDate: toQboDate(settlement.periodEnd),
    PrivateNote: [
      `${HAULSPAN_IDENTITY.webProductName} settlement ${settlement.id}`,
      `period ${toQboDate(settlement.periodStart)}–${toQboDate(settlement.periodEnd)}`,
      references ? `earnings ${references}` : null,
    ].filter(Boolean).join(" · "),
    Line: billLines,
  };
}

export function shouldPushBill(
  settlement: Pick<BillSettlement, "status">,
  payoutCents: number
): boolean {
  const status = settlement.status as SettlementStatus;
  return (status === "Finalized" || status === "Paid") && payoutCents > 0;
}
