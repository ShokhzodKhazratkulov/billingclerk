/** Pure validation/normalization for canonical ledger writes. No server imports. */
import { PostPaymentError } from "@/lib/payments/payment-errors";
import {
  ACTOR_KINDS,
  PAYMENT_DIRECTIONS,
  PAYMENT_METHODS,
  SHORT_PAY_REASON_CODES,
  type ActorKind,
  type PaymentDirection,
  type PaymentMethod,
  type ShortPayReasonCode,
} from "@/lib/payments/payment-vocabulary";

const POSTGRES_INT_MAX = 2_147_483_647;

export interface PostPaymentArgs {
  requestId: string;
  financialsId: string;
  amountCents: number;
  feeCents?: number | null;
  direction: string;
  method: string;
  referenceNumber?: string | null;
  receivedDate: Date;
  shortPayReasonCode?: string | null;
  shortPayNotes?: string | null;
  actorKind: string;
  postedByUserId?: string | null;
  postedByEmail?: string | null;
  remittanceBatchId?: string | null;
  paymentEvidenceId?: string | null;
  claimId?: string | null;
}

export interface ValidatedPostPaymentArgs {
  requestId: string;
  financialsId: string;
  amountCents: number;
  feeCents: number | null;
  direction: Exclude<PaymentDirection, "reversal">;
  method: PaymentMethod;
  referenceNumber: string | null;
  receivedDate: Date;
  shortPayReasonCode: ShortPayReasonCode | null;
  shortPayNotes: string | null;
  actorKind: ActorKind;
  postedByUserId: string | null;
  postedByEmail: string | null;
  remittanceBatchId: string | null;
  paymentEvidenceId: string | null;
  claimId: string | null;
}

function optionalText(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

function validPostgresInt(value: number): boolean {
  return Number.isInteger(value) && value >= 0 && value <= POSTGRES_INT_MAX;
}

export function validatePostPaymentArgs(
  args: PostPaymentArgs,
): ValidatedPostPaymentArgs {
  const requestId = optionalText(args.requestId);
  if (!requestId || requestId.length < 8 || requestId.length > 200) {
    throw new PostPaymentError(
      "invalid_request_id",
      "postPayment: requestId must contain 8 to 200 non-whitespace characters",
    );
  }
  const financialsId = optionalText(args.financialsId);
  if (!financialsId) {
    throw new PostPaymentError("not_found", "postPayment: financialsId is required");
  }
  if (!validPostgresInt(args.amountCents) || args.amountCents === 0) {
    throw new PostPaymentError(
      "invalid_amount",
      `postPayment: amountCents must be a positive PostgreSQL integer (got ${String(args.amountCents)})`,
    );
  }
  if (!(PAYMENT_DIRECTIONS as readonly string[]).includes(args.direction) || args.direction === "reversal") {
    throw new PostPaymentError(
      "invalid_direction",
      args.direction === "reversal"
        ? "postPayment: use postReversal for direction=reversal"
        : `postPayment: unknown direction ${JSON.stringify(args.direction)}`,
    );
  }
  if (!(PAYMENT_METHODS as readonly string[]).includes(args.method)) {
    throw new PostPaymentError("invalid_method", `postPayment: unknown method ${JSON.stringify(args.method)}`);
  }
  if (
    !(ACTOR_KINDS as readonly string[]).includes(args.actorKind) ||
    args.actorKind === "backfill"
  ) {
    throw new PostPaymentError("invalid_actor", `postPayment: unknown actorKind ${JSON.stringify(args.actorKind)}`);
  }
  if (!(args.receivedDate instanceof Date) || !Number.isFinite(args.receivedDate.getTime())) {
    throw new PostPaymentError("invalid_date", "postPayment: receivedDate must be a valid Date");
  }

  const feeCents = args.feeCents ?? null;
  if (
    feeCents !== null &&
    (!validPostgresInt(feeCents) || feeCents > args.amountCents || args.direction !== "receipt")
  ) {
    throw new PostPaymentError(
      "invalid_fee",
      "postPayment: feeCents must be a non-negative integer no greater than a receipt amount",
    );
  }

  const reason = optionalText(args.shortPayReasonCode);
  const validReason =
    reason !== null && (SHORT_PAY_REASON_CODES as readonly string[]).includes(reason);
  if (args.direction === "shortpay" ? !validReason : reason !== null) {
    throw new PostPaymentError(
      "invalid_shortpay_reason",
      args.direction === "shortpay"
        ? `postPayment: shortpay requires a valid reason (got ${JSON.stringify(args.shortPayReasonCode)})`
        : "postPayment: shortPayReasonCode is valid only for direction=shortpay",
    );
  }

  const postedByEmail = optionalText(args.postedByEmail);
  const postedByUserId = optionalText(args.postedByUserId);
  if (
    (args.actorKind === "user" && postedByEmail === null) ||
    (args.actorKind !== "user" && (postedByEmail !== null || postedByUserId !== null))
  ) {
    throw new PostPaymentError(
      "invalid_actor_identity",
      "postPayment: user postings require an email; non-user actors may not claim user identity",
    );
  }

  const paymentEvidenceId = optionalText(args.paymentEvidenceId);
  if (args.actorKind === "recon-agent" && paymentEvidenceId === null) {
    throw new PostPaymentError(
      "provenance_not_found",
      "postPayment: recon-agent postings require PaymentEvidence provenance",
    );
  }

  const claimId = optionalText(args.claimId);
  if (
    claimId !== null &&
    !(args.direction === "shortpay" && reason === "damage-chargeback")
  ) {
    throw new PostPaymentError(
      "invalid_claim_link",
      "postPayment: claimId is valid only for a damage-chargeback short-pay",
    );
  }

  return {
    requestId,
    financialsId,
    amountCents: args.amountCents,
    feeCents,
    direction: args.direction as ValidatedPostPaymentArgs["direction"],
    method: args.method as PaymentMethod,
    referenceNumber: optionalText(args.referenceNumber),
    receivedDate: new Date(args.receivedDate),
    shortPayReasonCode: reason as ShortPayReasonCode | null,
    shortPayNotes: optionalText(args.shortPayNotes),
    actorKind: args.actorKind as ActorKind,
    postedByUserId,
    postedByEmail,
    remittanceBatchId: optionalText(args.remittanceBatchId),
    paymentEvidenceId,
    claimId,
  };
}

export interface PostReversalArgs {
  financialsId: string;
  reversesPaymentId: string;
  voidReason: string;
  method: string;
  actorKind: string;
  postedByUserId?: string | null;
  postedByEmail?: string | null;
}

export interface ValidatedPostReversalArgs {
  financialsId: string;
  reversesPaymentId: string;
  voidReason: string;
  method: PaymentMethod;
  actorKind: ActorKind;
  postedByUserId: string | null;
  postedByEmail: string | null;
}

export function validatePostReversalArgs(
  args: PostReversalArgs,
): ValidatedPostReversalArgs {
  const financialsId = optionalText(args.financialsId);
  const reversesPaymentId = optionalText(args.reversesPaymentId);
  const voidReason = optionalText(args.voidReason);
  if (!financialsId || !reversesPaymentId) {
    throw new PostPaymentError("not_found", "postReversal: invoice and payment ids are required");
  }
  if (!voidReason) {
    throw new PostPaymentError("reversal_reason_required", "postReversal: voidReason must be non-empty");
  }
  if (!(PAYMENT_METHODS as readonly string[]).includes(args.method)) {
    throw new PostPaymentError("invalid_method", `postReversal: unknown method ${JSON.stringify(args.method)}`);
  }
  if (!(ACTOR_KINDS as readonly string[]).includes(args.actorKind) || args.actorKind === "backfill") {
    throw new PostPaymentError("invalid_actor", `postReversal: invalid actorKind ${JSON.stringify(args.actorKind)}`);
  }
  const postedByEmail = optionalText(args.postedByEmail);
  const postedByUserId = optionalText(args.postedByUserId);
  if (
    (args.actorKind === "user" && postedByEmail === null) ||
    (args.actorKind !== "user" && (postedByEmail !== null || postedByUserId !== null))
  ) {
    throw new PostPaymentError("invalid_actor_identity", "postReversal: actor identity does not match actorKind");
  }
  return {
    financialsId,
    reversesPaymentId,
    voidReason,
    method: args.method as PaymentMethod,
    actorKind: args.actorKind as ActorKind,
    postedByUserId,
    postedByEmail,
  };
}
