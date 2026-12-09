/**
 * Client-safe driver-expense contract — Phase 7 slice 4.
 *
 * ZERO SERVER IMPORTS. Native screens and `"use client"` components import
 * these types directly, so this module must never reach `db`, `with-org`,
 * `storage`, or `pg`; only `money.ts` types (already client-safe) are used.
 * Violating that breaks `next build` with "Can't resolve 'dns'/'fs'" while tsc
 * and vitest stay green (C-8).
 */
import type { Cents } from "@/lib/money";

export const DRIVER_EXPENSE_CATEGORIES = [
  { value: "fuel", label: "Fuel" },
  { value: "toll", label: "Toll" },
  { value: "lumper", label: "Lumper" },
  { value: "repair", label: "Repair" },
  { value: "other", label: "Other" },
] as const;

export type DriverExpenseCategory =
  (typeof DRIVER_EXPENSE_CATEGORIES)[number]["value"];

export function isDriverExpenseCategory(
  value: string
): value is DriverExpenseCategory {
  return DRIVER_EXPENSE_CATEGORIES.some((c) => c.value === value);
}

export const DRIVER_EXPENSE_STATUSES = [
  "Submitted",
  "Approved",
  "Rejected",
] as const;

export type DriverExpenseStatus = (typeof DRIVER_EXPENSE_STATUSES)[number];

/** One expense claim as the native app sees it. */
export interface MobileDriverExpense {
  id: string;
  driverId: string;
  driverName: string | null;
  loadId: string | null;
  loadNumber: string | null;
  category: DriverExpenseCategory;
  /** Integer cents, always > 0 (a DB CHECK enforces it). */
  amountCents: Cents;
  /** Day-grain UTC string (YYYY-MM-DD). Never a Date: a serialized Date
   *  crossing the wire can shift the day backwards in US time zones. */
  incurredOn: string;
  note: string | null;
  hasReceipt: boolean;
  status: DriverExpenseStatus;
  submittedAt: string;
  decidedAt: string | null;
  decisionNote: string | null;
  /** Whether THIS actor may decide THIS claim. Server-decided; the mutation
   *  route re-checks regardless (C-2). False on the submitter's own claim even
   *  for an office actor — nobody approves their own money. */
  canDecide: boolean;
}

/** Totals across the returned window. Submitted is what the office still owes a
 *  decision on; approved is what is payable but not yet carried into a
 *  settlement. */
export interface MobileExpenseSummary {
  submittedCount: number;
  submittedCents: Cents;
  approvedCents: Cents;
  /** True when the query hit its row ceiling, so the totals describe a WINDOW
   *  rather than every claim on the books (C-2). */
  truncated: boolean;
}
