import { demoCodPrompt } from '@/domain/fixtures';
import { apiRequest, apiRequestWithDeadline } from '@/lib/api';
import { ApiRequestError } from '@/lib/api-error';
import { mobileRuntimeModes } from '@/lib/runtime-modes';
import { isTransportFailure } from '@/offline/transport-failures';
import {
  codPromptResponseSchema,
  codReportResponseSchema,
  expenseListResponseSchema,
  expenseMutationResponseSchema,
  financeSummaryResponseSchema,
  loadFinanceResponseSchema,
  markPaidResponseSchema,
  type CodOutcomeValue,
  type CodPromptResponse,
  type CodReportResponse,
  type ExpenseListResponse,
  type ExpenseMutationResponse,
  type FinanceSummaryResponse,
  type LoadFinanceResponse,
  type MarkPaidResponse,
} from '@/lib/schemas';

/**
 * Query keys are scoped by `authenticationKey` so a sign-out or account switch
 * cannot serve the previous actor's money from cache.
 */
export function financeSummaryQueryKey(authenticationKey: string | null) {
  return ['mobile-finance-summary', authenticationKey] as const;
}

export function loadFinanceQueryKey(
  authenticationKey: string | null,
  loadId: string
) {
  return ['mobile-finance-load', authenticationKey, loadId] as const;
}

export function expenseListQueryKey(authenticationKey: string | null) {
  return ['mobile-finance-expenses', authenticationKey] as const;
}

export function fetchFinanceSummary(): Promise<FinanceSummaryResponse> {
  return apiRequest(
    '/api/mobile/v1/finance/summary',
    financeSummaryResponseSchema
  );
}

export function fetchLoadFinance(loadId: string): Promise<LoadFinanceResponse> {
  return apiRequest(
    `/api/mobile/v1/finance/loads/${encodeURIComponent(loadId)}`,
    loadFinanceResponseSchema
  );
}

export interface MarkPaidRequest {
  loadId: string;
  /** Client-generated, stable across retries of the SAME intent. Regenerating
   *  it on retry would defeat idempotency and double-book the payment. */
  requestId: string;
  amountCents: number;
  paidOn?: string;
  paymentReference?: string;
}

// Every write below runs under the standard request deadline: a socket iOS
// holds open on a dead network otherwise pins the submit button on a spinner
// for minutes, and an app killed in that state loses the response — the
// idempotent requestId plus refetch-on-settled recover a timeout; a hang has
// nothing to recover from.
export function markLoadPaid({
  loadId,
  ...body
}: MarkPaidRequest): Promise<MarkPaidResponse> {
  return apiRequestWithDeadline(
    `/api/mobile/v1/finance/loads/${encodeURIComponent(loadId)}/mark-paid`,
    markPaidResponseSchema,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }
  );
}

export function fetchExpenses(): Promise<ExpenseListResponse> {
  return apiRequest('/api/mobile/v1/finance/expenses', expenseListResponseSchema);
}

export interface SubmitExpenseRequest {
  requestId: string;
  category: 'fuel' | 'toll' | 'lumper' | 'repair' | 'other';
  amountCents: number;
  incurredOn: string;
  loadId?: string;
  note?: string;
}

export function submitExpense(
  body: SubmitExpenseRequest
): Promise<ExpenseMutationResponse> {
  return apiRequestWithDeadline(
    '/api/mobile/v1/finance/expenses',
    expenseMutationResponseSchema,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }
  );
}

/**
 * What a failed money WRITE should tell its operator.
 *
 * A transport failure or the 12s deadline means the app never heard back —
 * which is precisely the case where the write may have LANDED. Surfacing the
 * raw "fetch failed: request to /api/… timed out" under a headline asserting
 * "not recorded" told the driver a developer string and a possible lie at
 * once. Server messages (real HTTP statuses) pass through: they are written
 * for the operator and truthful about what happened.
 */
export function moneyWriteFailureMessage(error: unknown): string {
  if (error instanceof ApiRequestError) return error.message;
  if (isTransportFailure(error)) {
    return 'The network dropped before the app heard back — this may have been recorded anyway. Refresh before trying again.';
  }
  return error instanceof Error ? error.message : 'The request could not be sent.';
}

export interface ExpenseSubmitRecovery {
  /** A 409 means a claim already exists under this requestId with DIFFERENT
   *  money — the id is burned. Keeping it makes every later submit fail
   *  forever, including one where the driver fixed the amount. */
  rotateRequestId: boolean;
  message: string;
}

/**
 * What the screen should do after a failed submit. Kept a pure function so the
 * 409 dead-end has a test: the raw server line "This request ID was already
 * used…" told a driver nothing actionable.
 */
export function expenseSubmitRecovery(error: unknown): ExpenseSubmitRecovery {
  if (error instanceof ApiRequestError && error.status === 409) {
    return {
      rotateRequestId: true,
      message:
        'A claim was already filed under this attempt — check the list below before submitting again.',
    };
  }
  return { rotateRequestId: false, message: moneyWriteFailureMessage(error) };
}

export function decideExpense(
  expenseId: string,
  body: { decision: 'Approved' | 'Rejected'; note?: string }
): Promise<ExpenseMutationResponse> {
  return apiRequestWithDeadline(
    `/api/mobile/v1/finance/expenses/${encodeURIComponent(expenseId)}/decision`,
    expenseMutationResponseSchema,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }
  );
}

export function codPromptQueryKey(
  authenticationKey: string | null,
  loadId: string
) {
  return ['mobile-cod-prompt', authenticationKey, loadId] as const;
}

/**
 * M-41: `stop-closeout-screen.tsx`'s COD query enables on `load.isCod` alone
 * — demo's `authenticationKey` is the non-null string `'demo'`, so a
 * `isCod: true` demo load (BC-10491) fired this over the real network, the
 * only demo screen that reached live infra. The screen itself needs no
 * change: it only ever calls this function, and the fixture answers the
 * exact shape `codPromptResponseSchema` requires.
 */
export function fetchCodPrompt(loadId: string): Promise<CodPromptResponse> {
  if (mobileRuntimeModes.demoMode) {
    return Promise.resolve(demoCodPrompt(loadId));
  }
  return apiRequest(
    `/api/mobile/v1/finance/loads/${encodeURIComponent(loadId)}/cod-report`,
    codPromptResponseSchema
  );
}

export interface CodReportRequest {
  collectionStage?: "Pickup" | "Delivery";
  expectedDueCents?: number;
  paymentInstrument?: "cash" | "cashiers_check" | "check" | "other";
  paymentReference?: string;
  collectedAt?: string;

  loadId: string;
  /** Stable across retries of the SAME intent — regenerating it on retry would
   *  defeat idempotency. */
  requestId: string;
  amountCents: number;
  outcome: CodOutcomeValue;
  collectedOn: string;
  note?: string;
  tripScope?: {
    tripId: string;
    stopId: string;
    movementId: string;
  } | null;
}

export function reportCodCollected({
  loadId,
  ...body
}: CodReportRequest): Promise<CodReportResponse> {
  return apiRequestWithDeadline(
    `/api/mobile/v1/finance/loads/${encodeURIComponent(loadId)}/cod-report`,
    codReportResponseSchema,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }
  );
}
