/**
 * markPaidTx — compatibility adapter from measured reconciliation evidence to
 * the ACC-1 append-only payment ledger. Web, load creation, Telegram, and
 * reconciliation now all converge on postPayment; QBO's amount-less inference
 * deliberately creates no ledger entry and no paid cache.
 *
 * WHAT THE WEB PUT ENFORCES (mirrored here, same reasoning, C-2/C-5):
 *  - becomingPaid REQUIRES a measured amount (route.ts :652 `paidAmountMissing`): a
 *    Paid invoice with an UNKNOWN received amount is the C-5 ambiguity the app refuses.
 *    The caller passes the EVIDENCE's measured amountCents — never a gross-default; a
 *    NULL evidence amount can never reach an "exact" match (match.ts), so REC-2 never
 *    calls this without one, and this helper THROWS on a null/garbage amount as a
 *    belt-and-braces guard rather than silently booking $0.
 *  - COD billed-unpaid is refused (route.ts :512-520): a COD load collects cash at
 *    delivery and is off the AR books — it may only ever hold invoiceStatus Pending or
 *    Paid. This helper refuses to book Paid on a COD load whose current status is
 *    billed-unpaid (Invoiced|Sent|Overdue), the same contradiction the route rejects.
 *    (A COD load CAN legitimately be marked Paid — cash received — so COD alone is not
 *    a refusal; only COD + a billed-unpaid current status is.)
 *  - paidDate/paymentReference are derived or filled by the canonical ledger path;
 *    a real reference is never overwritten by a later post.
 *  - Overdue OWNERSHIP is never touched: this helper writes invoiceStatus="Paid"
 *    directly and NEVER writes an Overdue status — the Overdue⇄Sent two-way sync is
 *    cron-owned (Phase C1), and a payment book simply moves the row to Paid, out of the
 *    cron's ageable set. It does not clear/set Overdue as a side effect.
 *  - Money is integer CENTS end to end (C-5); the caller converts at its boundary.
 *    This helper NEVER re-derives the driver split (grossRate/driverPay/netProfit) —
 *    booking a broker payment is an AR-side event; the settlement snapshot is frozen
 *    payroll history and is deliberately left untouched (route.ts settled-load guard
 *    notes invoiceStatus/paidDate/paymentReference are NOT settlement-locked).
 *
 * SERVER-ONLY: runs inside a caller-supplied RLS-scoped tx (withOrg). It does the
 * money write ONLY — the caller owns the card flip, evidence consume, and audit row so
 * the whole approve is ONE atomic unit (C-7). Returns the before/after money snapshot
 * so the caller can build the moneyEditChanges audit diff.
 */
import { isDriverCollectionMethod } from "@/lib/collection-method";
import "server-only";
import type { Prisma } from "@prisma/client";
import { postPayment } from "@/lib/payments/post-payment";
import type { ActorKind, PaymentMethod } from "@/lib/payments/payment-vocabulary";

/** Invoice statuses that mean "a receivable is being chased" — the billed-unpaid set
 *  a COD load may never hold (mirrors BILLED_UNPAID_INVOICE_STATUSES in the web route's
 *  validation module; duplicated here as a local literal so this lib imports nothing
 *  route-shaped). */
const BILLED_UNPAID_STATUSES = ["Invoiced", "Sent", "Overdue"] as const;

/** A typed refusal — a contract violation on the STORED row (COD billed-unpaid) or a
 *  garbage amount, NOT an infra fault. The caller maps it to a clean actionable result
 *  (never a 500), same spirit as the route's sentinel returns. */
export class MarkPaidError extends Error {
  readonly reason: "amount_required" | "cod_billed_unpaid" | "not_found";
  constructor(reason: "amount_required" | "cod_billed_unpaid" | "not_found", message: string) {
    super(message);
    this.name = "MarkPaidError";
    this.reason = reason;
  }
}

/** The money snapshot markPaidTx returns (before + after) — the caller diffs it with
 *  audit.moneyEditChanges to record exactly what moved (D2). Integer cents. */
export interface MarkPaidSnapshot {
  invoiceStatus: string;
  paidAmountCents: number | null;
  paidDate: Date | null;
  paymentReference: string | null;
}

export interface MarkPaidResult {
  before: MarkPaidSnapshot;
  after: MarkPaidSnapshot;
  paymentId: string;
  deduplicated: boolean;
}

export interface MarkPaidArgs {
  /** Stable identity from the caller's outer command/evidence envelope. */
  requestId: string;
  financialsId: string;
  /** The MEASURED amount received, integer cents (never a gross-default — the caller
   *  passes the evidence's observed amount). REQUIRED and must be a finite integer
   *  ≥ 0; a null/NaN/negative throws MarkPaidError("amount_required"). */
  amountCents: number;
  /** The payment date — the evidence's stated date, or now(). Stamped append-once
   *  (only when the row has no paidDate yet — a pre-existing date is preserved). */
  paidDate: Date;
  /** The payer's remittance reference from the evidence. Filled ONLY when the row's
   *  paymentReference is currently NULL/empty (heals reference-less Paid rows without
   *  clobbering a real one). Absent/blank → no reference write. */
  paymentReference?: string | null;
  method?: PaymentMethod;
  feeCents?: number | null;
  actorKind: Exclude<ActorKind, "backfill">;
  postedByUserId?: string | null;
  postedByEmail?: string | null;
  paymentEvidenceId?: string | null;
}

/**
 * Book a payment on ONE Financials row inside the caller's RLS-scoped tx. Flips
 * invoiceStatus → "Paid", stamps paidAmountCents (the measured amount), paidDate
 * (append-once), and paymentReference (fill-only-if-empty). Refuses a COD billed-unpaid
 * row and a garbage amount. NEVER touches the driver split or Overdue ownership.
 *
 * The row is read INSIDE this tx (RLS-governed, orgId-scoped) so there is no TOCTOU
 * between the caller's live re-derive and this write — the guard sees the current row.
 */
export async function markPaidTx(
  tx: Prisma.TransactionClient,
  orgId: string,
  args: MarkPaidArgs
): Promise<MarkPaidResult> {
  const { financialsId, amountCents, paidDate } = args;

  // C-5: refuse a non-measured amount. A null evidence amount never reaches "exact"
  // (match.ts), so REC-2 never calls this without one — this is the belt-and-braces
  // guard against a future caller or a corrupt payload booking $0/garbage.
  if (!Number.isInteger(amountCents) || amountCents <= 0) {
    throw new MarkPaidError(
      "amount_required",
      `markPaidTx: a measured positive integer-cents amount is required (got ${String(amountCents)})`
    );
  }

  // LOCK THE ROW BEFORE READING IT (D-2026-0804-2, class C-7).
  //
  // Every guard below — COD refusal, paidDate append-once, paymentReference
  // fill-only-if-empty — is DECIDED from the row read here. Without a lock that
  // read is a snapshot: under READ COMMITTED a second booking reads the same
  // pre-state, decides the reference is still empty, blocks on the UPDATE, and
  // then overwrites a real remittance reference once the first commits. Both
  // callers are told they succeeded and one booking is gone.
  //
  // MEASURED before this lock existed, with the interleaving forced
  // deterministically: two bookings of the same invoice left
  // paymentReference = "WEB-OPERATOR", discarding "SUPERPAY-778". Reachable
  // without two humans — two of the four money writers are unattended crons,
  // and the QBO sync holds its read-to-write window open across an HTTP
  // round-trip per row.
  //
  // FOR UPDATE makes the second reader WAIT here and then read the committed
  // result of the first, so its guards see live state. Same house pattern as
  // settlements/read-create.ts and settings/settlement-policy/route.ts.
  // orgId is in the predicate so the lock can never be taken on another
  // tenant's row even with a bare id.
  await tx.$queryRaw`SELECT id FROM "Financials" WHERE id = ${financialsId} AND "orgId" = ${orgId} FOR UPDATE`;

  // Read the row within this tx (RLS + orgId scope) so the COD/append-once guards see
  // the live values. A load's paymentMethod lives on Load, not Financials — join it.
  const fin = await tx.financials.findFirst({
    where: { id: financialsId, orgId },
    select: {
      id: true,
      invoiceStatus: true,
      paidAmountCents: true,
      paidDate: true,
      paymentReference: true,
      load: { select: { paymentMethod: true } },
    },
  });
  if (!fin) {
    throw new MarkPaidError("not_found", `markPaidTx: Financials ${financialsId} not found in this org`);
  }

  // COD billed-unpaid refusal (route.ts :512-520 parity). A COD load may only ever be
  // Pending or Paid; if its CURRENT status is billed-unpaid the row is in a state the
  // web route forbids for COD, and booking Paid over it would paper a contradiction.
  const isCod = isDriverCollectionMethod(fin.load?.paymentMethod);
  const currentlyBilledUnpaid = (BILLED_UNPAID_STATUSES as readonly string[]).includes(fin.invoiceStatus);
  if (isCod && currentlyBilledUnpaid) {
    throw new MarkPaidError(
      "cod_billed_unpaid",
      `markPaidTx: refuse to book Paid on a COD load whose status is "${fin.invoiceStatus}" (billed-unpaid) — a COD receivable must be cleared first`
    );
  }

  const before: MarkPaidSnapshot = {
    invoiceStatus: fin.invoiceStatus,
    paidAmountCents: fin.paidAmountCents,
    paidDate: fin.paidDate,
    paymentReference: fin.paymentReference,
  };

  // ACC-1: this compatibility helper no longer writes Financials caches. It posts
  // one measured receipt through the canonical append-only ledger; recompute-paid
  // owns the derived cache and status transition.
  const posted = await postPayment(tx, orgId, {
    requestId: args.requestId,
    financialsId,
    amountCents,
    feeCents: args.feeCents,
    direction: "receipt",
    method: args.method ?? "unknown",
    referenceNumber: args.paymentReference,
    receivedDate: paidDate,
    actorKind: args.actorKind,
    postedByUserId: args.postedByUserId,
    postedByEmail: args.postedByEmail,
    paymentEvidenceId: args.paymentEvidenceId,
  });

  // READ BACK the row rather than describing what we believe we wrote. The old
  // snapshot was synthesized from the pre-update read, so under any interleaving
  // it asserted a state the row never held — and that snapshot is what the money
  // audit records as `after`. An audit trail that reports a state that never
  // existed is worse than no audit trail, because it is trusted.
  const written = await tx.financials.findFirst({
    where: { id: financialsId, orgId },
    select: {
      invoiceStatus: true,
      paidAmountCents: true,
      paidDate: true,
      paymentReference: true,
    },
  });
  if (!written) {
    throw new MarkPaidError(
      "not_found",
      `markPaidTx: Financials ${financialsId} vanished immediately after a successful update`
    );
  }

  const after: MarkPaidSnapshot = {
    invoiceStatus: written.invoiceStatus,
    paidAmountCents: written.paidAmountCents,
    paidDate: written.paidDate,
    paymentReference: written.paymentReference,
  };

  return {
    before,
    after,
    paymentId: posted.payment.id,
    deduplicated: posted.deduplicated,
  };
}
