/** Strict API-boundary schemas and conversions for ACC-1. */
import { z } from "zod";
import { parseDateDayStrict } from "@/lib/date-utils";
import { MoneyError, normalizeDollarInput, toCentsStrict } from "@/lib/money";
import {
  PAYMENT_METHODS,
  SHORT_PAY_REASON_CODES,
} from "@/lib/payments/payment-vocabulary";

const dollarWire = z.union([z.string().max(80), z.number().finite()]);
const optionalText = (max: number) => z.string().trim().max(max).optional().nullable();
const dateDay = z.string().refine((value) => parseDateDayStrict(value) !== null, {
  message: "Expected a real YYYY-MM-DD date",
});

export const paymentPostBodySchema = z.object({
  requestId: z.string().trim().min(8).max(200),
  financialsId: z.string().trim().min(1).max(120),
  amount: dollarWire,
  fee: dollarWire.optional().nullable(),
  direction: z.enum(["receipt", "shortpay", "adjustment"]),
  method: z.enum(PAYMENT_METHODS),
  referenceNumber: optionalText(120),
  receivedDate: dateDay,
  shortPayReasonCode: z.enum(SHORT_PAY_REASON_CODES).optional().nullable(),
  shortPayNotes: optionalText(1000),
  remittanceBatchId: optionalText(120),
  paymentEvidenceId: optionalText(120),
  claimId: optionalText(120),
}).strict();

export const paymentListQuerySchema = z.object({
  financialsId: z.string().trim().min(1).max(120),
}).strict();

export const paymentVoidBodySchema = z.object({
  financialsId: z.string().trim().min(1).max(120),
  paymentId: z.string().trim().min(1).max(120),
  reason: z.string().trim().min(1).max(1000),
}).strict();

export const remittanceBatchCreateBodySchema = z.object({
  requestId: z.string().trim().min(8).max(200),
  customerId: optionalText(120),
  payerLabel: z.string().trim().min(1).max(300),
  batchReference: optionalText(120),
  receivedDate: dateDay,
  statedTotal: dollarWire,
  method: z.enum(PAYMENT_METHODS),
  sourceDocumentId: optionalText(120),
}).strict();

export const remittanceBatchParamsSchema = z.object({
  id: z.string().trim().min(1).max(120),
}).strict();

export function requiredPositiveCents(value: string | number, field: string): number {
  const cents = toCentsStrict(value);
  if (cents <= 0) throw new MoneyError(`${field} must be a positive amount`);
  return cents;
}

export function optionalFeeCents(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined || value === "") return null;
  const normalized = normalizeDollarInput(value);
  if (normalized === null || normalized === "") {
    throw new MoneyError(`fee must be a complete dollar amount`);
  }
  if (Number(normalized) === 0) return 0;
  return toCentsStrict(value);
}

export function requiredDateDay(value: string, field: string): Date {
  const date = parseDateDayStrict(value);
  if (!date) throw new TypeError(`${field} must be a real YYYY-MM-DD date`);
  return date;
}
