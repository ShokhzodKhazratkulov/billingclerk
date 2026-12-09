/**
 * The "billed" predicate — the SINGLE authority for what counts as an invoiced
 * load, mirroring money.ts/date-utils.ts. Both the invoice document route
 * (src/app/api/invoices/document/route.ts, server) and billing-view.tsx
 * (client) import this rather than re-declaring the array/predicate locally.
 *
 * This lives in its OWN module — NOT invoice.ts — on purpose: invoice.ts pulls
 * in server-only deps (db/with-org/qbo), so a client component importing from
 * it would drag the whole server graph (pg → dns/fs) into the browser bundle
 * and fail the build. This file has ZERO imports, so it is client-safe.
 *
 * A number was allocated (Invoiced/Sent/Overdue/Paid) — NOT invoiceNumber
 * alone: on the reconciled prod data many billed loads carry a status but a
 * NULL invoiceNumber (imported, never web-invoiced), so an invoiceNumber-only
 * guard would 404 every real invoice.
 */
/**
 * The canonical invoice-status value union — the SINGLE source of truth for the
 * five stored invoiceStatus strings, mirroring the DB CHECK constraint (migration
 * 20260630020000_status_check_constraints). Lives HERE (zero server imports —
 * client-safe) so both server routes (validation.ts re-exports it for its zod
 * enum) AND "use client" UI (the billing filter facet, the reports-page invoice
 * filter) import ONE array instead of hand-copying the literal — a status added
 * here can't drift across the call sites (the drift the map flagged: use-loads.ts
 * was missing "Invoiced", billing-filters + reports/page each kept their own copy).
 */
export const INVOICE_STATUSES = ["Pending", "Invoiced", "Sent", "Overdue", "Paid"] as const;

/**
 * The invoice statuses a CLIENT may WRITE: INVOICE_STATUSES minus "Overdue".
 *
 * Phase C: "Overdue" is SYSTEM-OWNED — the daily billing cron is its only writer,
 * as a TWO-WAY date-sync: it PROMOTES billed+unpaid rows 1+ calendar day past due
 * (deriveOverdueUpdate) and DEMOTES Overdue back to Sent when the row is no
 * longer past due, e.g. after a Telegram snooze or dueDate edit moved the due
 * date into the future (deriveOverdueDemoteUpdate). Removing the dropdown option
 * alone would be a display-only guard (defect class C-2): both load write
 * boundaries (financialsInput on PUT /api/loads, loadCreateSchema on POST)
 * z.enum THIS set so a hand-crafted request can't set "Overdue" either.
 * Manually demoting OFF Overdue (picking "Sent"/"Paid" on a currently-Overdue
 * row) stays legal — the cron re-derives the correct value either direction on
 * its next run. READ/filter-side keeps the full INVOICE_STATUSES union
 * (filtering BY Overdue is always legal — reports/run, filter chips, templates).
 *
 * Declared as a literal `as const` tuple (not derived via .filter) because zod's
 * z.enum needs literal tuple typing; validation.test.ts pins it equal to
 * INVOICE_STATUSES minus "Overdue" so the two can never drift.
 */
export const CLIENT_SETTABLE_INVOICE_STATUSES = ["Pending", "Invoiced", "Sent", "Paid"] as const;

export const BILLED_INVOICE_STATUSES = ["Invoiced", "Sent", "Overdue", "Paid"] as const;

/**
 * Billed AND still open (unpaid): BILLED_INVOICE_STATUSES minus "Paid" —
 * Invoiced | Sent | Overdue. The canonical set for "an invoice that was sent and
 * hasn't been paid yet", derived from the array above so the two can never drift.
 *
 * Phase C: this is what the AR-chasing consumers (Telegram overdue digest,
 * sync-qbo invoice-push selection) filter on. Before the daily cron began auto-
 * deriving "Overdue", those sites filtered on "Invoiced" alone; once a long-past-
 * due row carries "Overdue", an "Invoiced"-only filter would silently drop exactly
 * the most-overdue invoices. Using this shared set keeps every such consumer in
 * lockstep. Zero server imports here (see module header) — client-safe too.
 */
export const BILLED_UNPAID_INVOICE_STATUSES = BILLED_INVOICE_STATUSES.filter(
  (s) => s !== "Paid"
) as ReadonlyArray<(typeof BILLED_INVOICE_STATUSES)[number]>;

export function isVoidableInvoiceStatus(status: string | null | undefined): boolean {
  return BILLED_UNPAID_INVOICE_STATUSES.includes(
    (status ?? "") as (typeof BILLED_INVOICE_STATUSES)[number]
  );
}

export function isBilled(
  invoiceNumber: string | null | undefined,
  invoiceStatus: string | null | undefined
): boolean {
  return (
    Boolean(invoiceNumber) ||
    BILLED_INVOICE_STATUSES.includes((invoiceStatus ?? "") as (typeof BILLED_INVOICE_STATUSES)[number])
  );
}
