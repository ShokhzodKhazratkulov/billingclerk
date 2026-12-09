import { z } from 'zod';

/**
 * Money-bearing mobile responses: settlements, invoices, expenses and COD.
 *
 * Split out of `schemas.ts` when that file crossed this repository's ~600 line
 * limit. `schemas.ts` re-exports everything here, so no caller changes.
 */

const financeCents = z.number().int();

export const mobileInvoiceStateSchema = z.enum([
  'Unbilled',
  'Invoiced',
  'Sent',
  'Overdue',
  'Paid',
]);

export const financeSummaryResponseSchema = z.object({
  summary: z.object({
    openReceivableCents: financeCents,
    overdueCents: financeCents,
    paidThisPeriodCents: financeCents,
    openCount: z.number().int().nonnegative(),
    overdueCount: z.number().int().nonnegative(),
    truncated: z.boolean(),
  }),
  receivables: z.array(
    z.object({
      loadId: z.string(),
      loadNumber: z.string().nullable(),
      customerName: z.string().nullable(),
      state: mobileInvoiceStateSchema,
      invoiceNumber: z.string().nullable(),
      grossCents: financeCents,
      paidCents: financeCents.nullable(),
      dueDay: z.string().nullable(),
      daysOverdue: z.number().int().nullable(),
      isCod: z.boolean(),
    })
  ),
});

export const loadFinanceResponseSchema = z.object({
  finance: z.object({
    loadId: z.string(),
    loadNumber: z.string().nullable(),
    customerName: z.string().nullable(),
    state: mobileInvoiceStateSchema,
    invoiceNumber: z.string().nullable(),
    executionScope: z.enum(['directLoad', 'trip']),
    tripId: z.string().nullable(),
    tripNumber: z.string().nullable(),
    grossCents: financeCents.nullable(),
    driverPayCents: financeCents.nullable(),
    netCents: financeCents.nullable(),
    paidCents: financeCents.nullable(),
    paidDay: z.string().nullable(),
    dueDay: z.string().nullable(),
    paymentReference: z.string().nullable(),
    isCod: z.boolean(),
    codAmountCents: financeCents.nullable(),
    paymentMethod: z.string().nullable().optional(),
    collectionStage: z.enum(["Pickup", "Delivery"]).nullable().optional(),
    canMarkPaid: z.boolean(),
    markPaidBlockedReason: z.enum(['cod', 'unbilled', 'paid']).nullable(),
  }),
});

export const markPaidResponseSchema = z.object({
  ok: z.literal(true),
  replayed: z.boolean(),
  result: z.object({
    loadId: z.string(),
    loadNumber: z.string().nullable(),
    state: mobileInvoiceStateSchema,
    paidCents: financeCents.nullable(),
    paidDay: z.string().nullable(),
    paymentReference: z.string().nullable(),
  }),
});

const driverExpenseSchema = z.object({
  id: z.string(),
  driverId: z.string(),
  driverName: z.string().nullable(),
  loadId: z.string().nullable(),
  loadNumber: z.string().nullable(),
  category: z.enum(['fuel', 'toll', 'lumper', 'repair', 'other']),
  amountCents: financeCents.positive(),
  incurredOn: z.string(),
  note: z.string().nullable(),
  hasReceipt: z.boolean(),
  status: z.enum(['Submitted', 'Approved', 'Rejected']),
  submittedAt: z.string(),
  decidedAt: z.string().nullable(),
  decisionNote: z.string().nullable(),
  canDecide: z.boolean(),
});

export const expenseListResponseSchema = z.object({
  expenses: z.array(driverExpenseSchema),
  summary: z.object({
    submittedCount: z.number().int().nonnegative(),
    submittedCents: financeCents,
    approvedCents: financeCents,
    truncated: z.boolean(),
  }),
  // Server-decided (C-2): drawn, never enforced, here. POST re-checks the
  // capability. Optional so an app updated ahead of a not-yet-deployed API
  // degrades to the old list-only screen instead of failing the whole parse.
  canSubmit: z.boolean().optional().default(false),
});

export const expenseMutationResponseSchema = z.object({
  ok: z.literal(true),
  replayed: z.boolean().optional(),
  expense: driverExpenseSchema,
});

export type FinanceSummaryResponse = z.infer<typeof financeSummaryResponseSchema>;
export type MobileReceivableRow =
  FinanceSummaryResponse['receivables'][number];
export type LoadFinanceResponse = z.infer<typeof loadFinanceResponseSchema>;
export type MarkPaidResponse = z.infer<typeof markPaidResponseSchema>;
export type ExpenseListResponse = z.infer<typeof expenseListResponseSchema>;
export type MobileExpenseRow = ExpenseListResponse['expenses'][number];
export type ExpenseMutationResponse = z.infer<
  typeof expenseMutationResponseSchema
>;

/**
 * COD field report (Phase 7 slice 3). EVIDENCE for the office's settlement
 * review — never a settlement edit. `amountCents` is `.nonnegative()`, not
 * `.positive()`: collecting nothing is a real outcome that must be reportable.
 */
export const codOutcomeSchema = z.enum([
  'full',
  'none',
  'partial',
  'office',
  'other',
]);

const codCollectionSchema = z.object({
  loadId: z.string(),
  loadNumber: z.string().nullable(),
  driverId: z.string(),
  amountCents: financeCents.nonnegative(),
  outcome: codOutcomeSchema,
  note: z.string().nullable(),
  collectedOn: z.string(),
  reportedAt: z.string(),
  acknowledged: z.boolean(),
  requestId: z.string().nullable().optional(),
  collectionStage: z.enum(["Pickup", "Delivery"]).optional(),
  collectionDueCents: financeCents.nonnegative().nullable().optional(),
  paymentInstrument: z.string().nullable().optional(),
  paymentReference: z.string().nullable().optional(),
  collectedAt: z.string().nullable().optional(),
  reviewedByUserId: z.string().nullable().optional(),
  reviewNote: z.string().nullable().optional(),
  tripScope: z
    .object({
      tripId: z.string(),
      stopId: z.string(),
      movementId: z.string(),
    })
    .nullable(),
});

export const codPromptResponseSchema = z.object({
  prompt: z.object({
    loadId: z.string(),
    loadNumber: z.string().nullable(),
    customerName: z.string().nullable(),
    isCod: z.boolean(),
    maxCollectibleCents: financeCents.nonnegative().nullable(),
    paymentMethod: z.string().optional(),
    collectionStage: z.enum(["Pickup", "Delivery"]).nullable().optional(),
    payer: z.string().nullable().optional(),
    acceptedInstrument: z.string().nullable().optional(),
    existing: codCollectionSchema.nullable(),
    canReport: z.boolean(),
  }),
});

export const codReportResponseSchema = z.object({
  ok: z.literal(true),
  replayed: z.boolean(),
  collection: codCollectionSchema,
});

export type CodOutcomeValue = z.infer<typeof codOutcomeSchema>;
export type CodPromptResponse = z.infer<typeof codPromptResponseSchema>;
export type MobileCodCollectionRow = z.infer<typeof codCollectionSchema>;
export type CodReportResponse = z.infer<typeof codReportResponseSchema>;
