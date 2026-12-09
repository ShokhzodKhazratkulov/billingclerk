/**
 * Client-safe native finance contract.
 *
 * Projects server-owned money into the shape the native office money screens
 * need. It NEVER computes money: every cents value here is copied from a
 * canonical server read (`operationalMoney`, `readInvoiceForLoad`, the
 * settlement statement). A total assembled in this module would be a C-5
 * defect, not a feature.
 *
 * ZERO SERVER IMPORTS. Native code and `"use client"` components import these
 * types directly, so this file must never reach `db`, `with-org`, `qbo`, or
 * `pg` — `money.ts` and `invoice-status.ts` are both already client-safe.
 * Violating that breaks `next build` with "Can't resolve 'dns'/'fs'" while
 * tsc and vitest stay green (C-8).
 */
import type { Cents } from "@/lib/money";
import type { MarkPaidIneligibleReason } from "@/lib/mark-paid-eligibility";

/** Payment states the native finance surface can display. Mirrors the billed
 *  vocabulary in `invoice-status.ts`; `Unbilled` covers a load with no invoice
 *  number allocated yet. */
export const MOBILE_INVOICE_STATES = [
  "Unbilled",
  "Invoiced",
  "Sent",
  "Overdue",
  "Paid",
] as const;

export type MobileInvoiceState = (typeof MOBILE_INVOICE_STATES)[number];

export function isMobileInvoiceState(
  value: string
): value is MobileInvoiceState {
  return (MOBILE_INVOICE_STATES as readonly string[]).includes(value);
}

/** One receivable row. Every cents field is server-derived. */
export interface MobileReceivable {
  loadId: string;
  loadNumber: string | null;
  customerName: string | null;
  state: MobileInvoiceState;
  invoiceNumber: string | null;
  grossCents: Cents;
  /** Cents actually RECEIVED, or null for UNKNOWN. Null is never 0: a stored 0
   *  means "paid literally nothing", a different fact from "we have not
   *  measured what came in" (`Financials.paidAmountCents` is nullable for
   *  exactly this reason). Rendering null as $0.00 would be a C-5 defect. */
  paidCents: Cents | null;
  /** Day-grain UTC string (YYYY-MM-DD) or null. Never a Date: a serialized
   *  Date crossing the wire can shift a stored delivery day backwards in US
   *  time zones. */
  dueDay: string | null;
  /** Whole days past due as measured by the SERVER against its own clock.
   *  The client must not derive this from `dueDay` — a device with a wrong
   *  clock would then disagree with the books. */
  daysOverdue: number | null;
  isCod: boolean;
}

/** The office money summary. Counts and totals are server-aggregated.
 *
 *  COD loads are excluded from every figure here, matching the standing owner
 *  rule in `ar-collected.ts`, `ar-snapshot.ts`, `billing-sections.ts`, and
 *  `billing-cron`. Cash collected at delivery is not a receivable. */
export interface MobileFinanceSummary {
  openReceivableCents: Cents;
  overdueCents: Cents;
  paidThisPeriodCents: Cents;
  openCount: number;
  overdueCount: number;
  /** True when the underlying query hit its row ceiling, so the totals above
   *  describe a WINDOW rather than the whole book. The UI must say so instead
   *  of presenting a truncated sum as complete (the C-2-shaped failure the
   *  mobile loads list already has at `take: 200`). */
  truncated: boolean;
}

/** Per-load money detail behind a receivable row. */
export interface MobileLoadFinance {
  paymentMethod?: string | null;
  collectionStage?: "Pickup" | "Delivery" | null;
  loadId: string;
  loadNumber: string | null;
  customerName: string | null;
  state: MobileInvoiceState;
  invoiceNumber: string | null;
  executionScope: "directLoad" | "trip";
  tripId: string | null;
  tripNumber: string | null;
  /** Revenue allocated to this Load, or null when money is not recorded. */
  grossCents: Cents | null;
  /** Direct-load pay/contribution only. Trip children return null because pay
   *  is confirmed once at Trip level, never repeated across child Loads. */
  driverPayCents: Cents | null;
  netCents: Cents | null;
  /** Null means UNKNOWN, not zero. See `MobileReceivable.paidCents`. */
  paidCents: Cents | null;
  paidDay: string | null;
  dueDay: string | null;
  paymentReference: string | null;
  isCod: boolean;
  /** Cash due at delivery on a COD load, or null when the load is not COD.
   *  DERIVED, never stored: no COD cents column exists anywhere in the schema —
   *  for a COD load the cash due is the load gross. */
  codAmountCents: Cents | null;
  /** Whether THIS actor may mutate payment state on THIS load, decided by the
   *  server. The client uses it to draw controls; the server re-checks on every
   *  mutation regardless (C-2: a hidden button is not a permission).
   *
   *  Mirrors `markPaidIneligibleReason` exactly — including its COD refusal. A
   *  COD load collects cash at delivery and never enters the invoice lifecycle,
   *  so there is no receivable to mark paid. */
  canMarkPaid: boolean;
  /** Why `canMarkPaid` is false, for an honest disabled-control label. Null when
   *  the action is available, or when the actor simply lacks `money.manage` (a
   *  capability gap is not a property of the load). */
  markPaidBlockedReason: MarkPaidIneligibleReason | null;
}

/** What a successful mark-paid returns. Every value is read back from the row
 *  the server actually wrote — never echoed from the request — so a client that
 *  requested one amount and hit an append-once guard sees the STORED truth. */
export interface MobileMarkPaidResult {
  loadId: string;
  loadNumber: string | null;
  state: MobileInvoiceState;
  paidCents: Cents | null;
  paidDay: string | null;
  paymentReference: string | null;
}
