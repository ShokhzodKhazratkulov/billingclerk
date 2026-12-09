import "server-only";

import type { Prisma } from "@prisma/client";
import { resolvePaymentReference } from "@/lib/financials/payment-reference";
import { toCents } from "@/lib/money";
import { postPayment } from "@/lib/payments/post-payment";
import {
  canManagePaymentState,
  PAYMENT_ROLE_ERROR_MESSAGE,
} from "@/lib/payments/payment-permissions";
import {
  authorizeCanonicalPaymentWriteTx,
  hasActiveEconomicPaymentTx,
  lockFinancialsTx,
} from "@/lib/payments/payment-post-support";
import { reverseAllActivePaymentsTx } from "@/lib/payments/reverse-all";

export class LoadPaymentStateStaleError extends Error {
  readonly code = "LOAD_PAYMENT_STATE_STALE";

  constructor() {
    super("The invoice payment state changed in another session. Refresh and retry.");
    this.name = "LoadPaymentStateStaleError";
  }
}

export class LoadPaymentRoleError extends Error {
  readonly code = "LOAD_PAYMENT_ROLE_BLOCKED";

  constructor() {
    super(PAYMENT_ROLE_ERROR_MESSAGE);
    this.name = "LoadPaymentRoleError";
  }
}

export interface LoadPaymentStateSnapshot {
  id: string;
  grossRate: number;
  invoiceAccessorialCents?: number;
  driverPay: number;
  netProfit: number;
  invoiceStatus: string;
  paidAmountCents: number | null;
  writeOffCents: number | null;
  paidDate: Date | null;
  paymentReference: string | null;
}

export type LoadRepriceStateSnapshot = LoadPaymentStateSnapshot;

function paymentStateChanged(
  locked: Awaited<ReturnType<typeof lockFinancialsTx>>,
  observed: LoadPaymentStateSnapshot,
): boolean {
  return locked.grossRate !== observed.grossRate ||
    (locked.invoiceAccessorialCents ?? 0) !== (observed.invoiceAccessorialCents ?? 0) ||
    locked.driverPay !== observed.driverPay ||
    locked.netProfit !== observed.netProfit ||
    locked.invoiceStatus !== observed.invoiceStatus ||
    locked.paidAmountCents !== observed.paidAmountCents ||
    locked.writeOffCents !== observed.writeOffCents ||
    locked.paidDate?.getTime() !== observed.paidDate?.getTime() ||
    locked.paymentReference !== observed.paymentReference;
}

/**
 * Acquire the canonical Financials seal and reject a payment intent derived
 * from a pre-lock snapshot if a competing ledger writer won first.
 */
export async function lockAndAssertLoadPaymentStateTx(
  tx: Prisma.TransactionClient,
  orgId: string,
  observed: LoadPaymentStateSnapshot,
) {
  const locked = await lockFinancialsTx(tx, orgId, observed.id, true);
  if (paymentStateChanged(locked, observed)) throw new LoadPaymentStateStaleError();
  await authorizeCanonicalPaymentWriteTx(tx);
  return locked;
}

/**
 * Seal a gross-rate edit against concurrent ledger writers. A price change is
 * payment-sensitive only when an active receipt/write-off exists: in that case
 * the current bundle must pass the canonical cutover gate and recompute the
 * derived Paid/open state after persisting the new gross.
 */
export async function lockAndPrepareLoadRepriceTx(
  tx: Prisma.TransactionClient,
  orgId: string,
  observed: LoadRepriceStateSnapshot,
  actorRole: string,
): Promise<boolean> {
  const locked = await lockFinancialsTx(tx, orgId, observed.id, true);
  if (
    paymentStateChanged(locked, observed)
  ) {
    throw new LoadPaymentStateStaleError();
  }
  if (await hasActiveEconomicPaymentTx(tx, orgId, observed.id)) {
    if (!canManagePaymentState(actorRole)) throw new LoadPaymentRoleError();
    await authorizeCanonicalPaymentWriteTx(tx);
    return true;
  }
  return false;
}

type PaymentRejection =
  | { paidRoleBlocked: true }
  | { paymentReferenceRejected: true }
  | { paidAmountMissing: true }
  | { paidCorrectionBlocked: true }
  | { paymentVoidReasonMissing: true }
  | { paidAmountRejected: true };

export interface LoadPaymentIntentInput {
  role: string;
  requestedInvoiceStatus?: string | null;
  currentInvoiceStatus?: string | null;
  paidAmountDollars?: number | string | null;
  incomingPaymentReference?: string | null;
  currentPaymentReference?: string | null;
  paymentVoidReason?: string | null;
}

export type LoadPaymentIntent = {
  ok: true;
  becomingPaid: boolean;
  leavingPaid: boolean;
  paidStateMutation: boolean;
  paidAmountToPost: number | undefined;
  paymentReferencePatch: string | undefined;
  paymentReferenceForPosting: string | null;
  paymentVoidReason: string | null;
};

/**
 * Resolve the legacy Load PUT's payment intent without writing anything.
 * Paid is a ledger-derived state: a transition requires a measured amount,
 * an existing total cannot be overwritten, and leaving Paid requires an
 * explicit reversal reason. Undefined distinguishes an omitted patch field
 * from a present null/empty value at the authorization boundary.
 */
export function resolveLoadPaymentIntent(
  input: LoadPaymentIntentInput,
): LoadPaymentIntent | { ok: false; rejection: PaymentRejection } {
  const wasPaid = input.currentInvoiceStatus === "Paid";
  const becomingPaid = input.requestedInvoiceStatus === "Paid" && !wasPaid;
  const leavingPaid =
    input.requestedInvoiceStatus != null &&
    input.requestedInvoiceStatus !== "Paid" &&
    wasPaid;
  const paidStateMutation =
    becomingPaid ||
    leavingPaid ||
    input.paidAmountDollars !== undefined ||
    input.incomingPaymentReference !== undefined;

  if (paidStateMutation && !canManagePaymentState(input.role)) {
    return { ok: false, rejection: { paidRoleBlocked: true } };
  }

  const stayingPaid = wasPaid && (
    input.requestedInvoiceStatus == null || input.requestedInvoiceStatus === "Paid"
  );
  const reference = resolvePaymentReference(
    input.incomingPaymentReference,
    input.currentPaymentReference,
    becomingPaid || stayingPaid,
  );
  if (reference.rejected) {
    return { ok: false, rejection: { paymentReferenceRejected: true } };
  }

  const paidAmountSent =
    input.paidAmountDollars != null && input.paidAmountDollars !== "";
  let paidAmountToPost: number | undefined;
  if (becomingPaid) {
    if (!paidAmountSent) return { ok: false, rejection: { paidAmountMissing: true } };
    paidAmountToPost = toCents(input.paidAmountDollars);
  } else if (stayingPaid && paidAmountSent) {
    return { ok: false, rejection: { paidCorrectionBlocked: true } };
  } else if (leavingPaid && !input.paymentVoidReason?.trim()) {
    return { ok: false, rejection: { paymentVoidReasonMissing: true } };
  } else if (paidAmountSent) {
    return { ok: false, rejection: { paidAmountRejected: true } };
  }

  const currentReference = input.currentPaymentReference?.trim() || null;
  return {
    ok: true,
    becomingPaid,
    leavingPaid,
    paidStateMutation,
    paidAmountToPost,
    paymentReferencePatch: reference.patch.paymentReference,
    paymentReferenceForPosting: reference.patch.paymentReference ?? currentReference,
    paymentVoidReason: input.paymentVoidReason?.trim() || null,
  };
}

export async function applyLoadPaymentTransitionTx(
  tx: Prisma.TransactionClient,
  orgId: string,
  actor: { userId: string; email: string },
  args: {
    requestId: string;
    financialsId: string;
    intent: LoadPaymentIntent;
    method: "cod" | "unknown";
  },
) {
  if (args.intent.becomingPaid && args.intent.paidAmountToPost !== undefined) {
    await postPayment(tx, orgId, {
      requestId: args.requestId,
      financialsId: args.financialsId,
      amountCents: args.intent.paidAmountToPost,
      direction: "receipt",
      method: args.method,
      referenceNumber: args.intent.paymentReferenceForPosting,
      receivedDate: new Date(),
      actorKind: "user",
      postedByUserId: actor.userId,
      postedByEmail: actor.email,
    });
  } else if (args.intent.leavingPaid) {
    await reverseAllActivePaymentsTx(tx, orgId, {
      financialsId: args.financialsId,
      reason: args.intent.paymentVoidReason!,
      postedByUserId: actor.userId,
      postedByEmail: actor.email,
    });
  }
  return tx.financials.findFirstOrThrow({
    where: { id: args.financialsId, orgId },
  });
}
