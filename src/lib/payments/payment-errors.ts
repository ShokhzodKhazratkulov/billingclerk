/** Typed payment-ledger refusals. Safe for route code to map to 400/404/409. */
export type PostPaymentErrorReason =
  | "not_found"
  | "invoice_sealed"
  | "invalid_adjustment_reason"
  | "adjustment_exceeds_balance"
  | "invalid_amount"
  | "invalid_fee"
  | "invalid_date"
  | "invalid_direction"
  | "invalid_method"
  | "invalid_request_id"
  | "invalid_actor"
  | "invalid_actor_identity"
  | "invalid_shortpay_reason"
  | "invalid_claim_link"
  | "provenance_not_found"
  | "provenance_mismatch"
  | "batch_not_found"
  | "batch_voided"
  | "batch_mismatch"
  | "cutover_pending"
  | "cutover_drift"
  | "duplicate_conflict"
  | "reversal_reason_required"
  | "reversal_target_not_found"
  | "reversal_target_already_voided"
  | "reversal_target_is_reversal"
  | "reversal_target_wrong_invoice";

export class PostPaymentError extends Error {
  readonly reason: PostPaymentErrorReason;

  constructor(reason: PostPaymentErrorReason, message: string) {
    super(message);
    this.name = "PostPaymentError";
    this.reason = reason;
  }
}

export function isPaymentCutoverPendingError(error: unknown): error is PostPaymentError {
  return error instanceof PostPaymentError && error.reason === "cutover_pending";
}

export function isPaymentCutoverDriftError(error: unknown): error is PostPaymentError {
  return error instanceof PostPaymentError && error.reason === "cutover_drift";
}

export function isPaymentCutoverError(error: unknown): error is PostPaymentError {
  return isPaymentCutoverPendingError(error) || isPaymentCutoverDriftError(error);
}
