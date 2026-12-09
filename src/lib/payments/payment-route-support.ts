import { NextResponse } from "next/server";
import { MoneyError } from "@/lib/money";
import { captureError } from "@/lib/observe";
import {
  isPaymentCutoverError,
  PostPaymentError,
} from "@/lib/payments/payment-errors";
import { isCheckViolation, isFkViolation, isUniqueViolation } from "@/lib/prisma-errors";

export const PAYMENT_ROLES = ["admin", "accountant"] as const;

export function paymentCutoverResponse(error: unknown): NextResponse | null {
  if (isPaymentCutoverError(error)) {
    return NextResponse.json(
      { error: error.message, reason: error.reason },
      { status: 503, headers: { "Retry-After": "30" } },
    );
  }
  return null;
}

export function paymentRouteError(error: unknown, scope: string): NextResponse {
  if (error instanceof MoneyError || error instanceof TypeError) {
    return NextResponse.json({ error: error.message }, { status: 400 });
  }
  const cutover = paymentCutoverResponse(error);
  if (cutover) return cutover;
  if (error instanceof PostPaymentError) {
    if (["not_found", "batch_not_found", "reversal_target_not_found"].includes(error.reason)) {
      return NextResponse.json({ error: error.message, reason: error.reason }, { status: 404 });
    }
    if (error.reason.startsWith("invalid_") || error.reason === "reversal_reason_required") {
      return NextResponse.json({ error: error.message, reason: error.reason }, { status: 400 });
    }
    return NextResponse.json({ error: error.message, reason: error.reason }, { status: 409 });
  }
  if (isUniqueViolation(error) || isFkViolation(error)) {
    return NextResponse.json({ error: "Payment state changed concurrently" }, { status: 409 });
  }
  if (isCheckViolation(error)) {
    return NextResponse.json({ error: "Payment data violated a ledger constraint" }, { status: 422 });
  }
  captureError(error, { scope });
  return NextResponse.json({ error: "Payment operation failed" }, { status: 500 });
}
