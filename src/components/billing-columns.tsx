"use client";

/**
 * Billing table COLUMN DEFS — extracted from billing-view.tsx (P-BILLING.filters
 * split) to keep that file under the ~600 LOC soft ceiling (ENGINEERING_STANDARDS.md)
 * as the filter bar grew it past that line. Byte-identical column behavior to the
 * pre-split inline `columns` useMemo — this is a pure lift-and-shift into its own
 * module, not a rewrite. `useBillingColumns` is a thin factory hook so billing-view
 * keeps the SAME memoization contract (identity only changes when a handler or
 * `generatingId` changes — never per search/filter keystroke).
 */
import { isDriverCollectionMethod } from "@/lib/collection-method";
import React, { useMemo } from "react";
import Link from "next/link";
import { FileText } from "@/components/kit/icons";
import { cn } from "@/lib/utils";
import { formatUSD, toCSVDecimal } from "@/lib/money";
import { loadDisplayReference } from "@/lib/load-display-reference";
import type { ColumnDef } from "@/components/kit/data-table";
import { Button } from "@/components/kit/button";
import { Input } from "@/components/kit/input";
import { CopyButton } from "@/components/kit/copy-button";
import { Badge } from "@/components/kit/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/kit/select";
import { DueDateCell } from "@/components/billing/due-date-editor";
import type { Load } from "@/lib/hooks/use-loads";
import { formatDateUTC } from "@/lib/date-utils";
import { invoiceStatusVariant } from "@/lib/status-colors";
import { isBilled } from "@/lib/invoice-status";
import { receivableBalanceCents } from "@/lib/billing-view-helpers";
import { missingInvoiceDocs, missingInvoiceDocsMessage } from "@/lib/invoice-gate";

/** Select-control tint per invoiceStatusVariant (status-colors.ts owns WHICH
 *  status maps to WHICH variant; this maps variant → select classes). One
 *  deliberate billing-view exception: the `neutral` variant (Pending) renders
 *  AMBER here, not gray — an unbilled delivered load is revenue leakage that
 *  must read as "needs action" on this screen. */
const INVOICE_SELECT_TINT: Record<ReturnType<typeof invoiceStatusVariant>, string> = {
  success: "bg-success-bg text-success border-transparent",
  info: "bg-primary/10 text-primary border-primary/20",
  error: "bg-danger-bg text-danger border-danger/20",
  // neutral (Pending) renders AMBER here, not gray — see block comment above.
  // warning (Sent) shares the same amber class on its own real-status merits.
  neutral: "bg-warning-bg text-warning border-transparent",
  warning: "bg-warning-bg text-warning border-transparent",
};

/**
 * Numeric widths are the single source of truth for Billing's fixed-layout
 * Ant table. CSS `min-w-*` on a cell does not update the colgroup or scroll.x;
 * it only makes the cell's contents paint over its neighbor.
 */
export const BILLING_TABLE_COLUMN_WIDTHS = {
  pickup: 128,
  carrier: 224,
  order: 184,
  driver: 176,
  receivables: 168,
  due: 156,
  status: 152,
  billing: 224,
  notes: 280,
} as const;

export interface UseBillingColumnsArgs {
  generatingId: string | null;
  onOpenLoad: (id: string) => void;
  handleStatusUpdate: (id: string, invStatus: string) => void;
  onEditDueDate: (load: Load, trigger: HTMLElement) => void;
  handleNotesUpdate: (id: string, notes: string) => void;
  handleGenerateInvoice: (id: string) => void;
}

/**
 * R11 REMOVED THE INLINE AGENT CHIP from the billing table.
 *
 * It rendered the one open dunning proposal for an invoice and offered
 * Approve / Dismiss through `useDecideAgentAction`, which called
 * `POST /api/agent-actions/:id/decide` — a route this release deletes, along
 * with the engine behind it.
 *
 * IT WAS NOT REPOINTED AT THE INBOX EXECUTOR, and the reason is a real one
 * rather than scope-fatigue: `POST /api/inbox/items/:id/actions` requires an
 * idempotency key, the item's `version` AND `sourceFingerprint` as a CAS pair,
 * and — for a money action — a typed confirmation. Half-porting that into a
 * table cell would produce a button that looks like the inbox's and is missing
 * the guards that make the inbox's safe, which is worse than no button.
 *
 * THE ACTION DID NOT DISAPPEAR; it moved to the surface built for it. `/decisions`
 * carries `ar.send_dunning` with the whole sandwich behind it, and the sidebar
 * badge now shows how many decisions are waiting there.
 */

/** ONE column set for ONE table over ALL visibleLoads. Memoized on the stable
 *  handler deps + generatingId so its identity only changes when a handler or
 *  the mid-generation row changes — never per search/filter keystroke. Money
 *  columns sort on RAW cents; Due Date on a numeric timestamp.
 *
 *  "Week" is now a FILTER (billing-filters.ts / billing-filter-bar.tsx), not a
 *  column — the old Week column is removed; weekStartDayNumber/weekLabel
 *  remain the single bucketing authority the filter calls. "Carrier Pay" /
 *  Driver Pay (financials.driverPay) is removed entirely (owner correction,
 *  P-BILLING.filters): driver pay is a Settlements concept, not a Billing/AR
 *  one — it never belonged on this table. */
export function useBillingColumns({
  generatingId,
  onOpenLoad,
  handleStatusUpdate,
  onEditDueDate,
  handleNotesUpdate,
  handleGenerateInvoice,
}: UseBillingColumnsArgs): ColumnDef<Load, unknown>[] {
  return useMemo<ColumnDef<Load, unknown>[]>(() => {
    const columns: ColumnDef<Load, unknown>[] = [
    {
      id: "pickup",
      accessorFn: (l) => {
        const date = l.pickupDate || l.dispatchDate || l.createdAt;
        const t = Date.parse(date);
        return isNaN(t) ? 0 : t;
      },
      header: "Pickup",
      sortDescFirst: true,
      meta: { width: BILLING_TABLE_COLUMN_WIDTHS.pickup, label: "Pickup", export: (l: Load) => (l.pickupDate ? formatDateUTC(new Date(l.pickupDate)) : "") },
      cell: ({ row }) => {
        const l = row.original;
        const date = l.pickupDate || l.dispatchDate || l.createdAt;
        const t = Date.parse(date);
        return (
          <span className="text-xs text-muted-foreground whitespace-nowrap">
            {isNaN(t) ? "—" : formatDateUTC(new Date(t))}
          </span>
        );
      },
    },
    {
      id: "carrier",
      // This is the table's single real keyboard action after row wrappers
      // returned to pure row/list semantics. It must never disappear through
      // the Columns chooser, or opening a load becomes pointer-only.
      enableHiding: false,
      accessorFn: (l) => l.customerName ?? "",
      header: "Customer",
      meta: { width: BILLING_TABLE_COLUMN_WIDTHS.carrier, label: "Customer", mobilePriority: 1 },
      // Urgency rail (color-depth sprint): applied to this FIRST content cell,
      // not the row — no per-row className hook is exposed to this column-defs
      // module (that's billing-view.tsx's rowClassName, out of scope here).
      // Negative margins bleed past TableCell's px-4 py-3 to reach the true row
      // edge; matching padding is restored so content position is unchanged.
      // The restore MUST be expressed in `--spacing` units, not `1rem`: the two
      // were interchangeable only while Tailwind spacing was rem-derived. With
      // `--spacing` pinned to 4px (globals.css) `-ml-4` is 16px while `1rem` is
      // 17px against the readability root, so the literal form would leave this
      // cell's content 1px right of every non-overdue sibling.
      cell: ({ row }) => (
        <div
          className={cn(
            row.original.financials?.invoiceStatus === "Overdue" &&
              "-my-3 -ml-4 border-l-[3px] border-l-danger py-3 pl-[calc(var(--spacing)*4-3px)]"
          )}
        >
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-label={`Open load ${loadDisplayReference(row.original)} for ${row.original.customerName}`}
            onClick={() => onOpenLoad(row.original.id)}
            className="flex h-auto min-h-8 w-full min-w-0 items-center justify-start whitespace-normal px-0 text-left hover:text-primary"
          >
            <span className="min-w-0 whitespace-normal break-words text-sm font-medium text-foreground">{row.original.customerName}</span>
          </Button>
        </div>
      ),
    },
    {
      id: "order",
      accessorFn: (l) => l.loadNumber ?? l.order?.externalOrderId ?? "",
      header: "Load / order",
      meta: { width: BILLING_TABLE_COLUMN_WIDTHS.order, fixed: "left", label: "Load / order", mobilePriority: 2 },
      cell: ({ row }) => {
        const loadNumber = row.original.loadNumber ?? row.original.order?.externalOrderId;
        return (
          <span className="inline-flex flex-wrap items-center gap-1 text-sm font-medium tabular-nums text-foreground">
            {loadNumber || "—"}
            {loadNumber && <CopyButton value={loadNumber} label={`Copy load number ${loadNumber}`} />}
          </span>
        );
      },
    },
    {
      id: "driver",
      // Source of truth = the joined driver.name (driverAssigned drifts to null
      // on driverId-only assignments). Fall back to the legacy string, then Unassigned.
      accessorFn: (l) => l.driver?.name ?? l.driverAssigned ?? "",
      header: "Driver",
      meta: { width: BILLING_TABLE_COLUMN_WIDTHS.driver, label: "Driver" },
      cell: ({ row }) => {
        const l = row.original;
        const name = l.driver?.name ?? l.driverAssigned ?? null;
        return (
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex size-7 shrink-0 items-center justify-center rounded-full border bg-muted text-xs font-semibold text-muted-foreground">
              {(name || "?")[0]}
            </div>
            <span className="min-w-0 truncate text-xs font-medium text-foreground">{name || "Unassigned"}</span>
          </div>
        );
      },
    },
    {
      // Receivables = what the BROKER still owes the carrier. Money IN.
      id: "receivables",
      accessorFn: receivableBalanceCents, // raw cents
      header: "Receivables",
      sortDescFirst: true,
      // export: dollars as plain decimal — the balance is integer cents.
      meta: { width: BILLING_TABLE_COLUMN_WIDTHS.receivables, className: "text-right", cellClassName: "text-right", label: "Receivables", export: (l: Load) => toCSVDecimal(receivableBalanceCents(l)), mobilePriority: 3 },
      cell: ({ row }) => {
        const status = row.original.financials?.invoiceStatus;
        return (
          <span
            className={cn(
              "text-sm font-semibold tabular-nums",
              status === "Paid"
                ? "text-money-pos"
                : status === "Overdue"
                  ? "text-danger"
                  : "text-foreground",
            )}
          >
            {formatUSD(receivableBalanceCents(row.original))}
            {receivableBalanceCents(row.original) < 0 && <span className="ml-1 text-xs font-normal">credit</span>}
          </span>
        );
      },
    },
    {
      id: "due",
      accessorFn: (l) => (l.financials?.dueDate ? Date.parse(l.financials.dueDate) : 0), // numeric ts
      header: "Due Date",
      sortDescFirst: false,
      meta: { width: BILLING_TABLE_COLUMN_WIDTHS.due, label: "Due Date" },
      cell: ({ row }) => {
        const load = row.original;
        return (
          <DueDateCell reference={load.loadNumber || load.id} dueDate={load.financials?.dueDate} paid={load.financials?.invoiceStatus === "Paid"} onEdit={(trigger) => onEditDueDate(load, trigger)} />
        );
      },
    },
    {
      id: "status",
      accessorFn: (l) => l.financials?.invoiceStatus ?? "Pending",
      header: "Status",
      meta: { width: BILLING_TABLE_COLUMN_WIDTHS.status, label: "Status", mobilePriority: 4 },
      cell: ({ row }) => {
        const load = row.original;
        // OWNER RULE (locked): a COD load is collected as cash at delivery and is
        // OFF the AR books (no due date, never Overdue, never dunned, excluded from
        // aging). It still shows its stored invoiceStatus (COD loads read "Paid"
        // once cash is collected) — the badge sits ALONGSIDE it so one glance says
        // "cash load, not AR." Display-only: the real exclusion is enforced
        // server-side (C-2); this badge never gates anything.
        const isCod = isDriverCollectionMethod(load.paymentMethod);
        return (
          <div className="flex flex-col gap-1">
          {isCod && (
            <Badge
              variant="neutral"
              className="w-fit text-3xs uppercase tracking-wide"
              title="Driver collection. Outside the invoice and AR lifecycle."
            >
              {load.paymentMethod}
            </Badge>
          )}
          <Select
            value={load.financials?.invoiceStatus || "Pending"}
            onValueChange={(v) => handleStatusUpdate(load.id, v)}
          >
            {/* Option values are the exact server-contract strings — unchanged. */}
            <SelectTrigger
              aria-label={`Invoice status for load ${load.loadNumber || load.id}`}
              size="sm"
              className={cn("w-full px-3 py-2 h-auto rounded-md text-xs font-medium uppercase tracking-wide transition-all cursor-pointer",
                INVOICE_SELECT_TINT[invoiceStatusVariant(load.financials?.invoiceStatus)]
              )}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="Pending">Pending</SelectItem>
              {/* System-allocated when an invoice is generated (createInvoice writes
                  "Invoiced"). Listed so a freshly-invoiced row doesn't render a blank
                  Status cell (a controlled select with no matching option shows empty). */}
              <SelectItem value="Invoiced">Invoiced</SelectItem>
              <SelectItem value="Sent">Sent</SelectItem>
              {/* Phase C: "Overdue" is now SYSTEM-OWNED — the daily billing cron
                  auto-derives it (billed + 1+ day past due + unpaid); a human can no
                  longer hand-set it, so it's NOT an offerable option. But a controlled
                  Select whose current value has no matching <SelectItem> renders BLANK,
                  so we still render the Overdue item WHEN the row already carries that
                  status (cron-set) — visible + selected, just not choosable on a
                  non-Overdue row. */}
              {load.financials?.invoiceStatus === "Overdue" && (
                <SelectItem value="Overdue">Overdue</SelectItem>
              )}
              <SelectItem value="Paid">Paid</SelectItem>
            </SelectContent>
          </Select>
          </div>
        );
      },
    },
    {
      // Billing state + the action to MAKE it billed. A delivered, not-yet-invoiced
      // load shows NOT BILLED + a Generate button; an invoiced load shows its
      // INV-… number + a billed badge. Non-delivered loads can't be invoiced.
      id: "billing",
      accessorFn: (l) => l.financials?.invoiceNumber ?? "",
      header: "Billing",
      enableSorting: false,
      meta: { width: BILLING_TABLE_COLUMN_WIDTHS.billing, label: "Billing" },
      cell: ({ row }) => {
        const load = row.original;
        const fin = load.financials;
        const status = fin?.invoiceStatus ?? "Pending";
        const hasNumber = !!fin?.invoiceNumber;
        // "Billed" = an invoice number was allocated (Invoiced/Sent/Overdue/Paid).
        // "Not billed" = delivered + still Pending, the state Generate clears.
        // isBilled() (src/lib/invoice.ts) is the shared authority with the
        // invoice document route — must never drift between the two.
        const billed = isBilled(fin?.invoiceNumber, status);
        const delivered = load.status === "Delivered";
        const generating = generatingId === load.id;
        const missingDocs = missingInvoiceDocs(
          load.invoiceDocs?.required,
          load.invoiceDocs?.present
        );
        const missingDocsReason = missingInvoiceDocsMessage(missingDocs);

        if (billed) {
          return (
            <div className="flex flex-col gap-1">
              <div className="flex flex-col gap-0.5">
                <span className="inline-flex w-fit items-center gap-1 text-3xs font-medium uppercase tracking-wide text-success bg-success-bg border border-transparent rounded px-1.5 py-0.5">
                  <FileText className="w-3 h-3" weight="light" /> Billed
                </span>
                {hasNumber && (
                  <span className="inline-flex w-fit items-center gap-1 text-2xs font-mono text-muted-foreground">
                    {fin!.invoiceNumber}
                    <CopyButton value={fin!.invoiceNumber!} label={`Copy invoice number ${fin!.invoiceNumber}`} />
                  </span>
                )}
                {/* Payer's remittance ref (audit trail) — shown when a payment was
                    reconciled against an external remittance doc. Distinct from OUR
                    invoice number above. Truncated to the cell width (full value in
                    the tooltip) so the long ref string never bleeds into the Notes
                    column — the mono ref is unbreakable and would otherwise overflow. */}
                {fin?.paymentReference && (
                  <span
                    className="flex max-w-[168px] items-center gap-1 text-2xs font-mono text-muted-foreground"
                    title={`Payment reference: ${fin.paymentReference}`}
                  >
                    <span aria-hidden className="shrink-0">↳</span>
                    {/* Show just the ref value; the "<Source>: " label prefix is
                        redundant (broker is already the row's Carrier) and eats the
                        narrow cell. Full labelled ref stays in the title tooltip. */}
                    <span className="truncate">
                      {fin.paymentReference.includes(": ")
                        ? fin.paymentReference.split(": ").slice(1).join(": ")
                        : fin.paymentReference}
                    </span>
                  </span>
                )}
                {/* Printable invoice document (Phase 7 #5) — a billed load has one.
                    NOT for COD (adversarial FIX D): the 105 legacy COD rows sit at
                    "Paid" (billed by isBilled) with NO real invoice — cash was
                    collected at delivery, so there is no invoice document to view
                    and createInvoice refuses to mint one. Display-only; the server
                    gate is createInvoice's COD rejection. */}
                {!isDriverCollectionMethod(load.paymentMethod) && (
                  <Link
                    href={`/invoices/${load.id}`}
                    className="w-fit text-2xs font-medium text-primary hover:underline"
                  >
                    View invoice
                  </Link>
                )}
              </div>
            </div>
          );
        }
        if (!delivered) {
          // Can't invoice a load that hasn't delivered — show why, no action.
          return (
            <div className="flex flex-col gap-1">
              <span
                title="Mark this load Delivered before generating an invoice."
                className="w-fit text-3xs font-medium uppercase tracking-wide text-muted-foreground border rounded px-1.5 py-0.5"
              >
                Not delivered
              </span>
            </div>
          );
        }
        // OWNER RULE (locked): a COD load is never invoiced — cash is collected at
        // delivery. Hide the Generate button (and the misleading "Not billed"
        // leakage badge: this load will never be billed). UX only — the REAL gate
        // is createInvoice's server-side COD rejection (C-2), which 400s any
        // hand-crafted POST /api/invoices for a COD load regardless.
        if (isDriverCollectionMethod(load.paymentMethod)) {
          return (
            <div className="flex flex-col gap-1">
              <span
                title="Driver collection. No invoice is issued for this load."
                className="w-fit text-3xs font-medium uppercase tracking-wide text-muted-foreground border rounded px-1.5 py-0.5"
              >
                {load.paymentMethod} — no invoice
              </span>
            </div>
          );
        }
        return (
          <div className="flex flex-col gap-1">
            <div className="flex items-center gap-2">
              <span className="text-3xs font-medium uppercase tracking-wide text-warning bg-warning-bg border border-transparent rounded px-1.5 py-0.5">
                Not billed
              </span>
              <Button
                variant="link"
                size="sm"
                onClick={() => handleGenerateInvoice(load.id)}
                disabled={generating || missingDocs.length > 0}
                title={missingDocsReason || undefined}
                className="h-auto p-0 text-2xs font-medium disabled:no-underline disabled:cursor-default"
              >
                {missingDocsReason || (generating ? "Generating…" : "Generate")}
              </Button>
            </div>
          </div>
        );
      },
    },
    {
      id: "notes",
      accessorFn: (l) => l.additionalNotes ?? "",
      header: "Notes",
      enableSorting: false,
      meta: { width: BILLING_TABLE_COLUMN_WIDTHS.notes, label: "Notes", export: (l: Load) => l.additionalNotes ?? "" },
      cell: ({ row }) => {
        const load = row.original;
        return (
          <div className="flex items-center gap-3 group/note">
            <FileText className="w-3.5 h-3.5 text-muted-foreground group-hover/note:text-primary" weight="light" />
            <Input
              type="text"
              // Uncontrolled (defaultValue), exactly as the pre-rewrite billing
              // table was: it reads additionalNotes on mount and thereafter the
              // user owns the text until blur commits it. Deliberately NOT keyed
              // on the load — a key would remount on every background react-query
              // refetch and wipe a half-typed note before the user blurs.
              defaultValue={load.additionalNotes ?? ""}
              onBlur={(e) => handleNotesUpdate(load.id, e.target.value)}
              placeholder="Add professional note..."
              aria-label={`Notes for load ${load.loadNumber || load.id}`}
              uiSize="sm"
              className="h-auto rounded-none border-x-0 border-t-0 border-b-transparent bg-transparent px-0 py-1 text-xs font-medium text-muted-foreground shadow-none placeholder:text-muted-foreground hover:border-b-border focus:border-b-primary focus:text-foreground"
            />
          </div>
        );
      },
    },
  ];
    return columns.sort((a, b) => ["order", "carrier", "pickup", "receivables", "due", "status", "billing", "driver", "notes"].indexOf(a.id ?? "") - ["order", "carrier", "pickup", "receivables", "due", "status", "billing", "driver", "notes"].indexOf(b.id ?? ""));
  }, [handleStatusUpdate, onEditDueDate, handleNotesUpdate, handleGenerateInvoice, generatingId, onOpenLoad]);
}
