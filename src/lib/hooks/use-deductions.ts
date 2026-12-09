"use client";

/**
 * TanStack Query data layer for Phase S deduction config — amortized deduction
 * plans and per-statement recurring deductions. Same shape as use-loads.ts:
 * every read/write routes through `requestJson` (res.ok → thrown Error, so
 * onError always fires), and every mutation invalidates its query key on success.
 *
 * Query keys are driver-scoped (['deduction-plans', driverId]) so the driver
 * profile / statement builder only refetches the driver it's showing. A create/
 * edit invalidates the whole family (predicate on the key prefix) since a POST
 * may target any driver.
 *
 * Money note (AGENTS.md): all money is INTEGER CENTS on the wire. These routes
 * take/return int cents (not dollarish) — pass cents straight through; do NOT
 * coerce or format money in this layer.
 */
import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationOptions,
} from "@tanstack/react-query";
import { toast } from "@/components/kit/toast";
import { requestJson } from "./request-json";

// ---------------------------------------------------------------------------
// Query keys
// ---------------------------------------------------------------------------

export const deductionPlansKey = ["deduction-plans"] as const;
export const recurringDeductionsKey = ["recurring-deductions"] as const;

// ---------------------------------------------------------------------------
// Read shapes — mirror the Prisma models (money fields are integer CENTS).
// ---------------------------------------------------------------------------

export interface DeductionPlan {
  id: string;
  driverId: string;
  description: string;
  totalAmountCents: number;
  installments: number;
  perInstallmentCents: number;
  appliedCents: number;
  status: "Active" | "Completed" | "Cancelled" | string;
  createdAt: string;
  updatedAt: string;
}

export interface RecurringDeduction {
  id: string;
  driverId: string;
  description: string;
  // P2-3: cost-center category (Insurance/ELD/…); null = uncategorized. Typed as a
  // plain string (not the union) so a legacy off-list value from the wire still
  // renders — the isDeductionCategory guard narrows it where a union is needed.
  category: string | null;
  flatCents: number;
  perMileCents: number;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

// ---------------------------------------------------------------------------
// Write payloads — mirror the zod schemas in validation.ts.
// ---------------------------------------------------------------------------

export interface CreateDeductionPlanInput {
  driverId: string;
  description: string;
  totalAmountCents: number;
  installments: number;
}

/** PATCH: either cancel (action:"cancel") or edit the description. */
export interface UpdateDeductionPlanInput {
  id: string;
  action?: "cancel";
  description?: string;
}

export interface CreateRecurringDeductionInput {
  driverId: string;
  description: string;
  // P2-3: optional cost-center category (null/omitted = uncategorized).
  category?: string | null;
  flatCents: number;
  perMileCents: number;
}

export interface UpdateRecurringDeductionInput {
  id: string;
  active?: boolean;
  description?: string;
  flatCents?: number;
  perMileCents?: number;
  // P2-3: set a category, or null to clear it back to uncategorized.
  category?: string | null;
}

type MutationExtras<TVars, TData> = Omit<
  UseMutationOptions<TData, Error, TVars>,
  "mutationFn"
>;

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

/** useDeductionPlans(driverId) — GET /api/deduction-plans?driverId=…, newest
 *  first. No initialData (same 30s-staleTime skip-mount reasoning as useDrivers);
 *  callers default `data` to [] in the destructure. */
export function useDeductionPlans(driverId: string | null | undefined, options?: { enabled?: boolean }) {
  return useQuery<DeductionPlan[]>({
    queryKey: [...deductionPlansKey, driverId ?? null],
    queryFn: () =>
      requestJson<DeductionPlan[]>(
        `/api/deduction-plans${driverId ? `?driverId=${encodeURIComponent(driverId)}` : ""}`
      ),
    enabled: (options?.enabled ?? true) && !!driverId,
  });
}

/** useRecurringDeductions(driverId) — GET /api/recurring-deductions?driverId=…. */
export function useRecurringDeductions(driverId: string | null | undefined, options?: { enabled?: boolean }) {
  return useQuery<RecurringDeduction[]>({
    queryKey: [...recurringDeductionsKey, driverId ?? null],
    queryFn: () =>
      requestJson<RecurringDeduction[]>(
        `/api/recurring-deductions${driverId ? `?driverId=${encodeURIComponent(driverId)}` : ""}`
      ),
    enabled: (options?.enabled ?? true) && !!driverId,
  });
}

// ---------------------------------------------------------------------------
// Mutations — invalidate the whole key family (a write may target any driver's
// list) then run the caller's onSuccess; toast the server message on error.
// ---------------------------------------------------------------------------

function useInvalidatingMutation<TVars, TData>(
  key: readonly string[],
  mutationFn: (vars: TVars) => Promise<TData>,
  options?: MutationExtras<TVars, TData>
) {
  const qc = useQueryClient();
  const { onSuccess, onError, ...rest } = options ?? {};
  return useMutation<TData, Error, TVars>({
    mutationFn,
    onSuccess: (...args) => {
      qc.invalidateQueries({ queryKey: key });
      onSuccess?.(...args);
    },
    onError: onError ?? ((e) => toast.error(e.message)),
    ...rest,
  });
}

/** useCreateDeductionPlan — POST /api/deduction-plans. */
export function useCreateDeductionPlan(options?: MutationExtras<CreateDeductionPlanInput, DeductionPlan>) {
  return useInvalidatingMutation<CreateDeductionPlanInput, DeductionPlan>(
    deductionPlansKey,
    (data) =>
      requestJson<DeductionPlan>("/api/deduction-plans", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
      }),
    options
  );
}

/** useUpdateDeductionPlan — PATCH /api/deduction-plans (cancel or relabel). */
export function useUpdateDeductionPlan(options?: MutationExtras<UpdateDeductionPlanInput, { success: boolean }>) {
  return useInvalidatingMutation<UpdateDeductionPlanInput, { success: boolean }>(
    deductionPlansKey,
    (data) =>
      requestJson<{ success: boolean }>("/api/deduction-plans", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
      }),
    options
  );
}

/** useCreateRecurringDeduction — POST /api/recurring-deductions. */
export function useCreateRecurringDeduction(options?: MutationExtras<CreateRecurringDeductionInput, RecurringDeduction>) {
  return useInvalidatingMutation<CreateRecurringDeductionInput, RecurringDeduction>(
    recurringDeductionsKey,
    (data) =>
      requestJson<RecurringDeduction>("/api/recurring-deductions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
      }),
    options
  );
}

/** useUpdateRecurringDeduction — PATCH /api/recurring-deductions (toggle/edit). */
export function useUpdateRecurringDeduction(options?: MutationExtras<UpdateRecurringDeductionInput, { success: boolean }>) {
  return useInvalidatingMutation<UpdateRecurringDeductionInput, { success: boolean }>(
    recurringDeductionsKey,
    (data) =>
      requestJson<{ success: boolean }>("/api/recurring-deductions", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
      }),
    options
  );
}
