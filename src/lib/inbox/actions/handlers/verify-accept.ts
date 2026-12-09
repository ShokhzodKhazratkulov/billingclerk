/**
 * `verify.accept_parsed_value` — WRITE THE DOCUMENT'S NUMBER ONTO THE INVOICE,
 * on a human's click.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * THIS IS OWNER RULING D4, AND IT IS A DELIBERATE REVERSAL
 * ────────────────────────────────────────────────────────────────────────────
 * `verify-agent/decide.ts` says, at the top: "Two decisions, NEITHER of which
 * touches money (locked doctrine — the agent never mutates the ledger; the human
 * resolves the discrepancy through the normal edit surfaces)." D4 changes
 * exactly one word of that and nothing else:
 *
 *   "The doctrine preserved is **no runtime LLM mutates money** — not *verify
 *    never mutates*, which is what produced 71 unpriced archive-only cards."
 *
 * The card says "your invoice says $2,000 and the rate confirmation you signed
 * says $1,800." Under the old rule the only thing the queue could do about that
 * was acknowledge it and send the operator to another screen to retype a number
 * they had just been shown — which is how a discrepancy card becomes an archive
 * entry. Here the operator accepts the DOCUMENT'S value, and it lands.
 *
 * NOTHING IS INFERRED, GENERATED OR PROPOSED. The value written is
 * `Document.parsedGrossCents` from the newest parse-bearing rate confirmation,
 * re-derived live inside the effect transaction by the verify engine's own
 * checker. No model runs. The request body carries no number
 * (`acceptParsedValueArgsSchema` is `{}` strict).
 *
 * ────────────────────────────────────────────────────────────────────────────
 * THE FOUR REFUSALS, and why each exists
 * ────────────────────────────────────────────────────────────────────────────
 *  1. **A SETTLED LOAD IS FROZEN.** `Load.settledOnSettlementId` non-null means
 *     this load's driver pay is already ON a finalized settlement — payroll
 *     history. Rewriting its gross would silently re-derive net profit against a
 *     statement that has been paid, and the settlement's own numbers would no
 *     longer foot. Refused as `stale`, with the reason on the card.
 *  2. **THE FINDING MUST STILL HOLD.** The card is a frozen snapshot; the live
 *     re-derive (the same `GATE 2.5` mirror the acknowledge path runs) must still
 *     produce a `gross-mismatch` for this load. If the numbers converged, or a
 *     different check now fires, there is nothing to accept.
 *  3. **THE MONEY MUST BE SANE.** `settleManual` is the one settlement formula
 *     and it THROWS on a gross below the existing driver pay — which is the real
 *     case this guard is for: accepting a document that says $600 on a load whose
 *     driver is owed $700 would persist a negative company profit. A throw here
 *     rolls back the claim, the receipt and the audit together.
 *  4. **A SPLIT ORDER IS EDITED IN BILLING.** The source rate is order-level,
 *     while this handler writes one legacy load allocation. Accepting the full
 *     rate into one split would destroy exact-cent conservation, so the Inbox
 *     offers source links but never this money shortcut for a split order.
 *
 * WHAT IT DOES NOT REWRITE DIRECTLY: `paidAmountCents`, `writeOffCents`, or
 * `paymentReference`. When active ledger economics exist, the gross edit is
 * sealed as a canonical write and the shared recompute authority may derive a
 * new `invoiceStatus`/`paidDate` from the unchanged ledger totals and new gross.
 */
import "server-only";

import type { Prisma } from "@prisma/client";
import type { z } from "zod";
import { logAction, moneyEditChanges } from "@/lib/audit";
import {
  LoadPaymentRoleError,
  LoadPaymentStateStaleError,
  lockAndPrepareLoadRepriceTx,
} from "@/lib/loads/update-payment";
import { MoneyError, settleManual } from "@/lib/money";
import { recomputePaidTx } from "@/lib/payments/recompute-paid";
// R11: `verify-agent/decide.ts` was deleted with the legacy queue; this function
// MOVED to `live-finding.ts` unchanged rather than being re-implemented — see
// that file's header for why a second copy would be C-17 with a money write on
// the end of it.
import { liveVerifyFinding } from "@/lib/verify-agent/live-finding";
import type { acceptParsedValueArgsSchema } from "../catalog";
import type {
  InboxLocalExecuteContext,
  InboxLocalHandler,
  InboxObservation,
  InboxPreconditionResult,
} from "../handler-contract";
import type { InboxItemRow } from "../../command-rows";
import { baseItemPrecondition, itemExposure } from "./common";

type AcceptParsedValueArgs = z.infer<typeof acceptParsedValueArgsSchema>;

/** The check this action answers. One value, named, so a future second accept
 *  verb cannot silently inherit this one's money write. */
const CHECK_TYPE = "gross-mismatch" as const;

/** A refusal raised inside the effect transaction; rolls everything back. */
class AcceptParsedValueRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AcceptParsedValueRefusal";
  }
}

/** Which load this card is about. `loadId` is the denormalised join key; a card
 *  whose `entityType` is `Load` names it in `entityId`. */
function loadIdFor(item: InboxItemRow): string | null {
  const id = item.loadId ?? (item.entityType === "Load" ? item.entityId : null);
  return id !== null && id.length > 0 ? id : null;
}

interface AcceptSubject {
  readonly loadId: string;
  readonly financialsId: string;
  readonly currentGrossCents: number;
  readonly invoiceAccessorialCents: number;
  readonly currentDriverPayCents: number;
  readonly currentNetProfitCents: number;
  readonly invoiceStatus: string;
  readonly paidAmountCents: number | null;
  readonly writeOffCents: number | null;
  readonly paidDate: Date | null;
  readonly paymentReference: string | null;
  /** The DOCUMENT's parsed gross — the value being accepted. Integer cents. */
  readonly docGrossCents: number;
  readonly fingerprint: string;
}

/**
 * Re-derive everything this action writes, from live rows, inside the caller's
 * transaction. Returns `null` when the finding no longer holds; THROWS when it
 * holds but the row is in a state this action must not write to.
 */
async function resolveAcceptSubject(
  tx: Prisma.TransactionClient,
  orgId: string,
  item: InboxItemRow,
  strict: boolean
): Promise<AcceptSubject | null> {
  const loadId = loadIdFor(item);
  if (loadId === null) return null;

  const load = await tx.load.findFirst({
    where: { orgId, id: loadId },
    select: {
      id: true,
      order: { select: { _count: { select: { loads: true } } } },
      settledOnSettlementId: true,
      financials: {
        select: {
          id: true,
          grossRate: true,
          invoiceAccessorialCents: true,
          driverPay: true,
          netProfit: true,
          invoiceStatus: true,
          paidAmountCents: true,
          writeOffCents: true,
          paidDate: true,
          paymentReference: true,
        },
      },
    },
  });
  if (load === null || load.financials === null) return null;
  if ((load.order?._count.loads ?? 1) > 1) {
    const message =
      `verify.accept_parsed_value: load ${loadId} belongs to a split order — ` +
      "the order total and driver allocations must be reviewed together in Billing";
    if (strict) throw new AcceptParsedValueRefusal(message);
    return null;
  }
  if (load.settledOnSettlementId !== null) {
    const message =
      `verify.accept_parsed_value: load ${loadId} is settled on ${load.settledOnSettlementId} — ` +
      `its driver pay is finalized payroll history and its gross may not be rewritten here`;
    if (strict) throw new AcceptParsedValueRefusal(message);
    return null;
  }

  const finding = await liveVerifyFinding(tx, orgId, loadId, CHECK_TYPE);
  if (finding === null) return null;
  const docGrossCents = finding.payload.docGrossCents;
  if (docGrossCents === undefined || !Number.isInteger(docGrossCents) || docGrossCents < 0) {
    // C-5: throw on garbage rather than writing a coerced number into the
    // ledger. A gross-mismatch finding without an integer document gross is a
    // corrupt parse, not a value to accept.
    const message =
      `verify.accept_parsed_value: the live finding for load ${loadId} carries no non-negative ` +
      `integer-cents document gross (${JSON.stringify(docGrossCents)})`;
    if (strict) throw new MoneyError(message);
    return null;
  }

  return {
    loadId,
    financialsId: load.financials.id,
    currentGrossCents: load.financials.grossRate,
    invoiceAccessorialCents: load.financials.invoiceAccessorialCents,
    currentDriverPayCents: load.financials.driverPay,
    currentNetProfitCents: load.financials.netProfit,
    invoiceStatus: load.financials.invoiceStatus,
    paidAmountCents: load.financials.paidAmountCents,
    writeOffCents: load.financials.writeOffCents,
    paidDate: load.financials.paidDate,
    paymentReference: load.financials.paymentReference,
    docGrossCents,
    fingerprint: finding.fingerprint,
  };
}

export const acceptParsedValueHandler: InboxLocalHandler<AcceptParsedValueArgs> = {
  actionId: "verify.accept_parsed_value",
  effectClass: "local",
  summaryKeys: [
    "loadId",
    "financialsId",
    "fingerprint",
    "previousGrossCents",
    "grossRateCents",
    "driverPayCents",
    "netProfitCents",
  ],
  exposure: itemExposure,

  async preconditions(tx, orgId, item): Promise<InboxPreconditionResult> {
    const base = await baseItemPrecondition(tx, orgId, item);
    if (base.outcome !== "fresh") return base;

    const loadId = loadIdFor(item);
    if (loadId === null) {
      return { outcome: "gone", reason: "this card names no load" };
    }
    const load = await tx.load.findFirst({
      where: { orgId, id: loadId },
      select: {
        id: true,
        settledOnSettlementId: true,
        financials: { select: { id: true } },
        order: { select: { _count: { select: { loads: true } } } },
      },
    });
    if (load === null) return { outcome: "gone", reason: "the load no longer exists" };
    if (load.financials === null) {
      return { outcome: "gone", reason: "the load carries no financials row to write to" };
    }
    if ((load.order?._count.loads ?? 1) > 1) {
      return {
        outcome: "stale",
        reason:
          "this is a split order — review the order total and both driver allocations together in Billing",
      };
    }
    if (load.settledOnSettlementId !== null) {
      // `stale`, not `gone`: the load is right there, and the operator needs to
      // read WHY the queue will not write it. The executor stores this sentence
      // on the item as `blockedReason`.
      return {
        outcome: "stale",
        reason:
          "this load is on a finalized settlement — its gross may not be rewritten from the queue " +
          "without voiding that settlement first",
      };
    }

    const subject = await resolveAcceptSubject(tx, orgId, item, false);
    if (subject === null) {
      return {
        outcome: "stale",
        reason:
          "the gross mismatch no longer holds against live data — the numbers converged, " +
          "or a different check now fires for this load",
      };
    }
    if (subject.docGrossCents < subject.currentDriverPayCents) {
      return {
        outcome: "stale",
        reason:
          `accepting the document's ${subject.docGrossCents} cents would put the gross below the ` +
          `driver's ${subject.currentDriverPayCents} cents of pay, which the settlement formula refuses`,
      };
    }
    return { outcome: "fresh", reason: "the gross mismatch still holds and the load is unsettled" };
  },

  async execute(ctx: InboxLocalExecuteContext<AcceptParsedValueArgs>) {
    const subject = await resolveAcceptSubject(ctx.tx, ctx.orgId, ctx.item, true);
    if (subject === null) {
      throw new AcceptParsedValueRefusal(
        "verify.accept_parsed_value: the gross mismatch stopped holding before the write"
      );
    }

    // THE ONE SETTLEMENT FORMULA. Driver pay is held CONSTANT — this action
    // accepts what the broker's document says the load billed, which says
    // nothing about what the driver was promised — and net profit is re-derived
    // so the gross = driverPay + netProfit identity stays exact to the cent.
    // `settleManual` throws on a driver overpay rather than persisting a
    // loss-making invoice.
    const settled = settleManual(subject.docGrossCents, subject.currentDriverPayCents);

    let recomputeAfterGrossEdit = false;
    try {
      recomputeAfterGrossEdit = await lockAndPrepareLoadRepriceTx(
        ctx.tx,
        ctx.orgId,
        {
          id: subject.financialsId,
          grossRate: subject.currentGrossCents,
          invoiceAccessorialCents: subject.invoiceAccessorialCents,
          driverPay: subject.currentDriverPayCents,
          netProfit: subject.currentNetProfitCents,
          invoiceStatus: subject.invoiceStatus,
          paidAmountCents: subject.paidAmountCents,
          writeOffCents: subject.writeOffCents,
          paidDate: subject.paidDate,
          paymentReference: subject.paymentReference,
        },
        ctx.actor.role,
      );
    } catch (error) {
      if (
        error instanceof LoadPaymentStateStaleError ||
        error instanceof LoadPaymentRoleError
      ) {
        throw new AcceptParsedValueRefusal(`verify.accept_parsed_value: ${error.message}`);
      }
      throw error;
    }

    const updated = await ctx.tx.financials.updateMany({
      // GUARDED on the values this decision was made against: a concurrent edit
      // that moved the gross or the driver pay makes this a zero-row update
      // rather than an overwrite of somebody else's number.
      where: {
        orgId: ctx.orgId,
        id: subject.financialsId,
        grossRate: subject.currentGrossCents,
        driverPay: subject.currentDriverPayCents,
      },
      data: {
        grossRate: settled.grossRate,
        driverPay: settled.driverPay,
        netProfit: settled.netProfit,
      },
    });
    if (updated.count !== 1) {
      throw new AcceptParsedValueRefusal(
        `verify.accept_parsed_value: the invoice moved under this decision (affected ${updated.count}) — ` +
          `refusing to overwrite a gross this transaction did not read`
      );
    }

    if (recomputeAfterGrossEdit) {
      await recomputePaidTx(ctx.tx, ctx.orgId, subject.financialsId);
    }

    await logAction(
      { orgId: ctx.orgId, userId: ctx.actor.userId, email: ctx.actor.email, role: ctx.actor.role },
      {
        action: "inbox.verify.accepted_parsed_gross",
        entityType: "Financials",
        entityId: subject.financialsId,
        changes:
          moneyEditChanges(
            {
              grossRate: subject.currentGrossCents,
              driverPay: subject.currentDriverPayCents,
              netProfit: subject.currentNetProfitCents,
            },
            {
              grossRate: settled.grossRate,
              driverPay: settled.driverPay,
              netProfit: settled.netProfit,
              fingerprint: subject.fingerprint,
              inboxItemId: ctx.item.id,
            }
          ) ?? { before: {}, after: { grossRate: settled.grossRate } },
      },
      ctx.tx
    );

    return {
      effectRef: subject.financialsId,
      summary: {
        loadId: subject.loadId,
        financialsId: subject.financialsId,
        fingerprint: subject.fingerprint,
        previousGrossCents: subject.currentGrossCents,
        grossRateCents: settled.grossRate,
        driverPayCents: settled.driverPay,
        netProfitCents: settled.netProfit,
      },
    };
  },

  /**
   * OBSERVE: re-read the `Financials` row in a LATER transaction and require all
   * THREE settlement values to be exactly what this effect wrote.
   *
   * All three, not just the gross: `netProfit` is the derived value, and a row
   * whose gross moved while its net did not is a broken identity — reporting
   * that as a confirmed success is how a reconciliation error becomes invisible.
   */
  async observe(tx, orgId, _item, record): Promise<InboxObservation> {
    const financialsId = record.summary.financialsId;
    const row =
      typeof financialsId === "string"
        ? await tx.financials.findFirst({
            where: { orgId, id: financialsId },
            select: { id: true, grossRate: true, driverPay: true, netProfit: true },
          })
        : null;
    const changed =
      row !== null &&
      row.grossRate === record.summary.grossRateCents &&
      row.driverPay === record.summary.driverPayCents &&
      row.netProfit === record.summary.netProfitCents;

    return {
      changed,
      itemState: "Resolved",
      outcomeCode: changed ? "parsed_value_accepted" : "parsed_value_not_observed",
      outcomeRef: row?.id ?? null,
      observedState: {
        grossRate: row?.grossRate ?? null,
        driverPay: row?.driverPay ?? null,
        netProfit: row?.netProfit ?? null,
      },
      reason: changed
        ? "the invoice was read back carrying exactly the settlement this action wrote"
        : "the invoice does not read back with the settlement this action wrote",
    };
  },
};
