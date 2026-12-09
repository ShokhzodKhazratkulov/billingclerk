"use client";

/**
 * The Payments board's row presentations, lifted out of payments-board.tsx so
 * that file stays orchestration (sections, drag wiring, dialogs) and this one
 * stays presentation. Split for the LOC ceiling; no behavior moved with it.
 *
 * Two shapes, one drag contract — every row is a dnd-kit draggable keyed by
 * load id and tagged with its section, so the board's drop resolver treats a
 * list row and a card identically:
 *  - PaymentCardBody / DraggablePaymentRow — the full card (Action Required,
 *    and the drag overlay), which shows the required-action line.
 *  - ListPaymentRow — the collapsed one-line row (Upcoming, Recently Paid).
 */
import {
  ArrowCounterClockwise,
  CaretRight,
  ClockCounterClockwise,
  DotsSixVertical,
  EnvelopeSimple,
  MagnifyingGlass,
  PhoneCall,
} from "@/components/kit/icons";
import { useDraggable } from "@dnd-kit/core";
import { useId, useState } from "react";
import { StatusDot } from "@/components/kit/status-dot";
import { Button } from "@/components/kit/button";
import { formatDateUTC } from "@/lib/date-utils";
import { formatUSD } from "@/lib/money";
import { invoiceStatusVariant } from "@/lib/status-colors";
import { billingSectionAmountCents, type BillingSection } from "@/lib/billing-sections";
import type { Load } from "@/lib/hooks/use-loads";
import { cn } from "@/lib/utils";
import { canRevertInvoice } from "@/components/invoice-revert-dialog";
import { requestPaymentHistory } from "@/components/payments-history";

function listRowDate(row: BillingSection["rows"][number], sectionKey: BillingSection["key"]): {
  label: string;
  value: string;
} {
  return sectionKey === "recentlyPaid"
    ? { label: "Paid", value: formatDateUTC(row.load.financials?.paidDate) }
    : { label: "Due", value: formatDateUTC(row.load.financials?.dueDate) };
}

export function PaymentCardBody({
  row,
  showRequiredAction,
  overlay = false,
  showGrip = false,
}: {
  row: BillingSection["rows"][number];
  showRequiredAction: boolean;
  overlay?: boolean;
  /** Drag affordance in the header row — same DotsSixVertical treatment as
   *  ListPaymentRow's grip button. Only the in-place DraggablePaymentRow card
   *  sets this; the DragOverlay clone (already lifted) doesn't need it. */
  showGrip?: boolean;
}) {
  const { load } = row;
  const financials = load.financials;
  const label = load.loadNumber ?? load.id;

  return (
    <div className={cn(
      "bg-background",
      overlay && "w-[320px] rounded-lg border shadow-lg"
    )}>
      <div className="w-full p-4 text-left">
        <div className="flex items-start justify-between gap-3">
          <div className="flex min-w-0 items-start gap-2">
            {showGrip && (
              <DotsSixVertical
                className="mt-0.5 size-3.5 shrink-0 text-muted-foreground"
                weight="bold"
                aria-hidden="true"
              />
            )}
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold text-foreground">{load.customerName}</p>
              <p className="mt-0.5 text-xs font-mono text-muted-foreground">{label}</p>
            </div>
          </div>
          <p className="shrink-0 text-sm font-semibold tabular-nums text-money-pos">
            {formatUSD(billingSectionAmountCents(load))}
          </p>
        </div>

        <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-3 text-xs">
          <div>
            <dt className="text-muted-foreground">Invoice due</dt>
            <dd className="mt-1 font-medium text-foreground">
              {formatDateUTC(financials?.dueDate)}
            </dd>
          </div>
          <div>
            <dt className="text-muted-foreground">Payment status</dt>
            <dd className="mt-1">
              <StatusDot variant={invoiceStatusVariant(financials?.invoiceStatus)}>
                {financials?.invoiceStatus ?? "Pending"}
              </StatusDot>
            </dd>
          </div>
          {showRequiredAction ? (
            <div className="col-span-2">
              <dt className="text-muted-foreground">Required action</dt>
              <dd className="mt-1 font-medium text-danger">{row.requiredAction}</dd>
            </div>
          ) : null}
        </dl>
      </div>
    </div>
  );
}

export function DraggablePaymentRow({
  row,
  sectionKey,
  onOpenLoad,
  canResend,
  lastSent,
  onResend,
  canReviewIssues,
  onLogCall,
  onRevert,
  onOpenHistory,
}: {
  row: BillingSection["rows"][number];
  sectionKey: BillingSection["key"];
  onOpenLoad: (loadId: string) => void;
  canResend: boolean;
  lastSent: string | null;
  onResend: (load: Load) => void;
  canReviewIssues: boolean;
  onLogCall: (load: Load) => void;
  onRevert: (load: Load) => void;
  onOpenHistory: (loadId: string) => void;
}) {
  const { setNodeRef, attributes, listeners, isDragging } = useDraggable({
    id: row.load.id,
    data: { sectionKey },
  });
  const label = row.load.loadNumber ?? row.load.id;

  const showReminder = sectionKey !== "recentlyPaid" && row.load.financials?.invoiceStatus !== "Paid";
  return (
    <article
      className={cn(
        "overflow-hidden rounded-lg border bg-background shadow-xs transition-colors hover:border-primary/30",
        // Peripheral urgency rail (color-depth sprint): Action Required cards get
        // a 3px danger edge — the section itself is already the urgent bucket, so
        // every card here reads it; Upcoming/Recently Paid (ListPaymentRow) get
        // no rail at all — scarcity is the signal, not decoration on every row.
        sectionKey === "actionRequired" && "border-l-[3px] border-l-danger"
      )}
    >
      <div
        ref={setNodeRef}
        {...listeners}
        {...attributes}
        role="button"
        tabIndex={0}
        aria-label={`Open load ${label} for ${row.load.customerName}`}
        onClick={() => onOpenLoad(row.load.id)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !isDragging) {
            event.preventDefault();
            onOpenLoad(row.load.id);
            return;
          }
          listeners?.onKeyDown?.(event);
        }}
        className={cn(
          "touch-none cursor-grab rounded-t-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset active:cursor-grabbing",
          isDragging && "opacity-30"
        )}
      >
        <PaymentCardBody row={row} showRequiredAction={sectionKey === "actionRequired"} showGrip />
      </div>
      <footer className="flex min-h-10 items-center justify-between gap-2 border-t px-3 py-2">
        {showReminder ? (
          <span className="text-2xs text-muted-foreground">
            {lastSent ? `Last sent: ${formatDateUTC(lastSent)}` : "Not sent manually"}
          </span>
        ) : <span />}
        <div className="flex flex-wrap justify-end gap-1.5">
            {showReminder && canResend ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 px-2 text-xs"
                onClick={() => onResend(row.load)}
              >
                <EnvelopeSimple aria-hidden="true" />
                Send reminder
              </Button>
            ) : null}
            {showReminder && sectionKey === "actionRequired" && canResend ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 px-2 text-xs"
                onClick={() => onLogCall(row.load)}
              >
                <PhoneCall aria-hidden="true" />
                Log call
              </Button>
            ) : null}
            {showReminder && canResend && canRevertInvoice(row.load.financials?.invoiceStatus) ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 px-2 text-xs"
                onClick={() => onRevert(row.load)}
              >
                <ArrowCounterClockwise aria-hidden="true" />
                Void invoice
              </Button>
            ) : null}
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 px-2 text-xs"
              onClick={() => requestPaymentHistory(onOpenHistory, row.load.id)}
            >
              <ClockCounterClockwise aria-hidden="true" />
              History
            </Button>
            {sectionKey === "actionRequired" && row.load.needsReview && canReviewIssues ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 px-2 text-xs"
                onClick={() => onOpenLoad(row.load.id)}
              >
                <MagnifyingGlass aria-hidden="true" />
                Review issue
              </Button>
            ) : null}
        </div>
      </footer>
    </article>
  );
}

/**
 * The minimal list row used by Upcoming / Recently Paid. Collapsed it is one
 * scannable line (broker · load# · amount · the date that matters); expanding
 * reveals the status badge and the same action set the full card offers.
 *
 * Drag, disclosure, and open are three sibling buttons. A native <summary>
 * cannot contain the other two focusable controls without exposing a serious
 * nested-interactive accessibility violation. Keeping the actions as siblings
 * also prevents dnd-kit's Space handler (and a pointer click on the grip) from
 * toggling the disclosure.
 */
export function ListPaymentRow({
  row,
  sectionKey,
  onOpenLoad,
  canResend,
  lastSent,
  onResend,
  onRevert,
  onOpenHistory,
}: {
  row: BillingSection["rows"][number];
  sectionKey: BillingSection["key"];
  onOpenLoad: (loadId: string) => void;
  canResend: boolean;
  lastSent: string | null;
  onResend: (load: Load) => void;
  onRevert: (load: Load) => void;
  onOpenHistory: (loadId: string) => void;
}) {
  const { setNodeRef, attributes, listeners, isDragging } = useDraggable({
    id: row.load.id,
    data: { sectionKey },
  });
  const { load } = row;
  const label = load.loadNumber ?? load.id;
  const date = listRowDate(row, sectionKey);
  const showReminder = sectionKey !== "recentlyPaid" && load.financials?.invoiceStatus !== "Paid";
  const [isExpanded, setIsExpanded] = useState(false);
  const detailsId = useId();

  return (
    <article
      className={cn(
        "overflow-hidden rounded-md border bg-background transition-colors hover:border-primary/30",
        isDragging && "opacity-30"
      )}
    >
      <div className="flex items-center gap-1 px-3 py-2">
        <button
          type="button"
          ref={setNodeRef}
          {...listeners}
          {...attributes}
          aria-label={`Drag invoice ${label} for ${load.customerName} between payment sections`}
          className="-ml-1 flex size-7 touch-none shrink-0 cursor-grab items-center justify-center rounded text-muted-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring active:cursor-grabbing"
        >
          <DotsSixVertical className="size-3.5" weight="bold" aria-hidden="true" />
        </button>
        <button
          type="button"
          aria-expanded={isExpanded}
          aria-controls={detailsId}
          aria-label={`${isExpanded ? "Collapse" : "Expand"} payment details for load ${label}`}
          onClick={() => setIsExpanded((expanded) => !expanded)}
          className="flex size-7 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <CaretRight
            className={cn(
              "size-3 transition-transform motion-reduce:transition-none",
              isExpanded && "rotate-90"
            )}
            weight="bold"
            aria-hidden="true"
          />
        </button>
        {/* Row text keeps the card's one-click open behavior. Disclosure has its
            own adjacent control, so opening a load never also expands the row. */}
        <button
          type="button"
          onClick={() => onOpenLoad(load.id)}
          aria-label={`Open load ${label} for ${load.customerName}`}
          className="flex min-w-0 flex-1 items-center gap-3 rounded text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
            {load.customerName}
          </span>
          {/* Label yields before date/amount: at the kanban's 1/3-column width
              the fixed spans outgrow the row, so the load number truncates
              instead of pushing the money outside the card. */}
          <span className="min-w-6 truncate font-mono text-2xs text-muted-foreground">{label}</span>
          <span className="shrink-0 text-2xs text-muted-foreground">
            {date.label} {date.value}
          </span>
          <span className="shrink-0 text-sm font-semibold tabular-nums text-money-pos">
            {formatUSD(billingSectionAmountCents(load))}
          </span>
        </button>
      </div>

      <div
        id={detailsId}
        hidden={!isExpanded}
        className="flex flex-wrap items-center justify-between gap-2 border-t px-3 py-2"
      >
        <div className="flex items-center gap-2">
          <StatusDot variant={invoiceStatusVariant(load.financials?.invoiceStatus)}>
            {load.financials?.invoiceStatus ?? "Pending"}
          </StatusDot>
          {load.needsReview && <Button variant="ghost" size="sm" onClick={() => onOpenLoad(load.id)}>Review document details</Button>}
          {showReminder ? (
            <span className="text-2xs text-muted-foreground">
              {lastSent ? `Last sent: ${formatDateUTC(lastSent)}` : "Not sent manually"}
            </span>
          ) : null}
        </div>
        <div className="flex flex-wrap justify-end gap-1.5">
          {showReminder && canResend ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 px-2 text-xs"
              onClick={() => onResend(load)}
            >
              <EnvelopeSimple aria-hidden="true" />
              Send reminder
            </Button>
          ) : null}
          {showReminder && canResend && canRevertInvoice(load.financials?.invoiceStatus) ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 px-2 text-xs"
              onClick={() => onRevert(load)}
            >
              <ArrowCounterClockwise aria-hidden="true" />
              Void invoice
            </Button>
          ) : null}
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-7 px-2 text-xs"
            onClick={() => requestPaymentHistory(onOpenHistory, load.id)}
          >
            <ClockCounterClockwise aria-hidden="true" />
            History
          </Button>
        </div>
      </div>
    </article>
  );
}
