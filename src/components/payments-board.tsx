"use client";

import { useMemo, useState } from "react";
import {
  closestCorners,
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  pointerWithin,
  TouchSensor,
  useDroppable,
  useSensor,
  useSensors,
  type Announcements,
  type CollisionDetection,
  type DragEndEvent,
  type DragStartEvent,
  type ScreenReaderInstructions,
} from "@dnd-kit/core";
import {
  CaretRight,
  CheckCircle,
  ClockCountdown,
  WarningCircle,
} from "@/components/kit/icons";
import { Badge } from "@/components/kit/badge";
import { EmptyState } from "@/components/empty-state";
import { QueryError, TableSkeleton } from "@/components/kit/query-state";
import { formatUSD } from "@/lib/money";
import {
  classifyBillingSections,
  RECENTLY_PAID_WINDOW_DAYS,
  type BillingSection,
} from "@/lib/billing-sections";
import type { Load } from "@/lib/hooks/use-loads";
import {
  applyPaymentDrop,
  resolvePaymentDrop,
} from "@/lib/billing-board-drag";
import { cn } from "@/lib/utils";
import { toast } from "@/components/kit/toast";
import { useInvoiceDeliveries } from "@/lib/hooks/use-invoice-resend";
import { useLogInvoiceCall } from "@/lib/hooks/use-invoice-call";
import { InvoiceCallDialog } from "@/components/invoice-call-dialog";
import { InvoiceReminderDialog } from "@/components/invoice-reminder-dialog";
import { InvoiceRevertDialog } from "@/components/invoice-revert-dialog";
import {
  DraggablePaymentRow,
  ListPaymentRow,
  PaymentCardBody,
} from "@/components/payments-board-rows";

interface PaymentsBoardProps {
  loads: readonly Load[];
  isLoading: boolean;
  error: Error | null;
  onRetry: () => void;
  onOpenLoad: (loadId: string) => void;
  onRequestMarkPaid: (load: Load) => void;
  onOpenHistory: (loadId: string) => void;
  canResend: boolean;
  canReviewIssues: boolean;
}

export { requestPaymentHistory } from "@/components/payments-history";

const SECTION_META = {
  upcoming: {
    title: "Upcoming Payments",
    description: "Billed and not yet due",
    emptyTitle: "No upcoming payments",
    emptyDescription: "Invoices with a future or unset due date will appear here.",
    icon: ClockCountdown,
    iconClass: "bg-warning-bg text-warning",
    badgeVariant: "warning",
    accentBorderClass: "border-t-warning",
  },
  actionRequired: {
    title: "Action Required",
    description: "Overdue invoices and review issues",
    emptyTitle: "No action required",
    emptyDescription: "Past-due invoices and review flags will appear here.",
    icon: WarningCircle,
    iconClass: "bg-danger-bg text-danger",
    badgeVariant: "error",
    accentBorderClass: "border-t-danger",
  },
  recentlyPaid: {
    title: "Recently Paid",
    description: `Paid in the last ${RECENTLY_PAID_WINDOW_DAYS} days`,
    emptyTitle: "No recent payments",
    emptyDescription: "Payments recorded in the last 30 days will appear here.",
    icon: CheckCircle,
    iconClass: "bg-success-bg text-success",
    badgeVariant: "success",
    accentBorderClass: "border-t-success",
  },
} as const;

/**
 * Column order — Action Required leads. The board is a work queue, so the set
 * that needs a human today sits leftmost. Upcoming and Recently Paid render as
 * collapsible one-line lists; Action Required keeps the full card because its
 * rows carry a required-action line worth reading in place.
 */
const SECTION_ORDER = ["actionRequired", "upcoming", "recentlyPaid"] as const;

/**
 * Collision detection: POINTER-FIRST, corner fallback.
 *
 * The sections are the only droppables; every card is drag-only. `closestCorners`
 * alone ranked by the DRAGGED CARD's rect corners (the pointer plays no role), so a
 * ~391px card dragged rightward — its rect straddling the Upcoming↔Recently-Paid
 * gap — resolved to "upcoming" even with the pointer a third of the way INTO the
 * Recently Paid column (live-measured: upcoming 170.5 vs recentlyPaid 273.8). That
 * mis-resolution fed resolvePaymentDrop("actionRequired","upcoming",…) → the bogus
 * "Overdue clears itself…" toast, so a valid Action Required → Recently Paid drop
 * silently failed (D-2026-0720-3, owner-reported "Ready Logistics won't move").
 *
 * `pointerWithin` ranks by where the POINTER actually is — which is what the user
 * aims with, and which was inside the correct section in every failing case.
 *
 * The `closestCorners` fallback is gated to KEYBOARD drags only (no pointer
 * coordinates). For a POINTER drag we keep `pointerWithin`'s result verbatim,
 * including an empty list when the pointer is outside every section — that yields
 * `over = null` and handleDragEnd's clean noop, instead of `closestCorners`
 * snapping an off-board drop to the nearest column and firing a bogus invalid
 * toast. Live-measured: without this gate, a mouse drop in the page whitespace
 * resolved to "upcoming" and toasted.
 */
const pointerFirstCollision: CollisionDetection = (args) => {
  if (args.pointerCoordinates == null) return closestCorners(args);
  return pointerWithin(args);
};

function PaymentSection({
  section,
  onOpenLoad,
  canResend,
  deliveries,
  onResend,
  canReviewIssues,
  onLogCall,
  onRevert,
  onOpenHistory,
}: {
  section: BillingSection;
  onOpenLoad: (loadId: string) => void;
  canResend: boolean;
  deliveries: ReadonlyMap<string, string>;
  onResend: (load: Load) => void;
  canReviewIssues: boolean;
  onLogCall: (load: Load) => void;
  onRevert: (load: Load) => void;
  onOpenHistory: (loadId: string) => void;
}) {
  const meta = SECTION_META[section.key];
  const Icon = meta.icon;
  const { setNodeRef, isOver } = useDroppable({ id: section.key });
  // Action Required keeps the full card treatment; the other two are lists.
  const asList = section.key !== "actionRequired";

  const body =
    section.rows.length === 0 ? (
      <EmptyState
        icon={Icon}
        title={meta.emptyTitle}
        description={meta.emptyDescription}
        className={asList ? "min-h-32" : "min-h-52"}
      />
    ) : (
      section.rows.map((row) =>
        asList ? (
          <ListPaymentRow
            key={row.load.id}
            row={row}
            sectionKey={section.key}
            onOpenLoad={onOpenLoad}
            canResend={canResend}
            lastSent={deliveries.get(row.load.id) ?? null}
            onResend={onResend}
            onRevert={onRevert}
            onOpenHistory={onOpenHistory}
          />
        ) : (
          <DraggablePaymentRow
            key={row.load.id}
            row={row}
            sectionKey={section.key}
            onOpenLoad={onOpenLoad}
            canResend={canResend}
            lastSent={deliveries.get(row.load.id) ?? null}
            onResend={onResend}
            canReviewIssues={canReviewIssues}
            onLogCall={onLogCall}
            onRevert={onRevert}
            onOpenHistory={onOpenHistory}
          />
        )
      )
    );

  const header = (
    <div className="flex items-start justify-between gap-4">
      <div className="flex min-w-0 items-start gap-3">
        {asList ? (
          <CaretRight
            className="mt-1 size-3.5 shrink-0 text-muted-foreground transition-transform group-open:rotate-90"
            weight="bold"
            aria-hidden="true"
          />
        ) : null}
        <div className={cn("mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-lg", meta.iconClass)}>
          <Icon className="size-5" weight="duotone" aria-hidden="true" />
        </div>
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 id={`payments-${section.key}`} className="text-sm font-semibold text-foreground">
              {meta.title}
            </h2>
            <Badge variant={meta.badgeVariant}>{section.rows.length}</Badge>
          </div>
          <p className="mt-1 text-xs text-muted-foreground">{meta.description}</p>
        </div>
      </div>
      <p className="shrink-0 text-sm font-semibold tabular-nums text-foreground">
        {formatUSD(section.totalCents)}
      </p>
    </div>
  );

  return (
    <section
      ref={setNodeRef}
      className={cn(
        "min-w-0 rounded-xl border border-t-2 bg-card transition-colors",
        meta.accentBorderClass,
        isOver && "border-primary bg-primary/5"
      )}
      aria-labelledby={`payments-${section.key}`}
    >
      {asList ? (
        // `open` by default: a section is a work surface, not a drawer to find.
        // Collapsing is opt-in per session, and the rows stay in the DOM either
        // way, so a collapsed section remains a valid drop target for a drag.
        <details className="group" open>
          <summary className="cursor-pointer list-none border-b px-5 py-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset [&::-webkit-details-marker]:hidden">
            {header}
          </summary>
          <div className="space-y-2 p-3">{body}</div>
        </details>
      ) : (
        <>
          <header className="border-b px-5 py-4">{header}</header>
          <div className="space-y-3 p-3">{body}</div>
        </>
      )}
    </section>
  );
}

export function PaymentsBoard({
  loads,
  isLoading,
  error,
  onRetry,
  onOpenLoad,
  onRequestMarkPaid,
  onOpenHistory,
  canResend,
  canReviewIssues,
}: PaymentsBoardProps) {
  const sections = useMemo(() => classifyBillingSections(loads), [loads]);
  const { data: deliveryRows = [] } = useInvoiceDeliveries();
  const logCall = useLogInvoiceCall();
  const [reminderLoad, setReminderLoad] = useState<Load | null>(null);
  const [callLoad, setCallLoad] = useState<Load | null>(null);
  const [revertLoad, setRevertLoad] = useState<Load | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 8 } }),
    useSensor(KeyboardSensor, {
      keyboardCodes: { start: ["Space"], cancel: ["Escape", "Tab"], end: ["Space", "Enter"] },
    })
  );

  const rowByLoadId = useMemo(() => {
    const rows = [
      ...sections.upcoming.rows,
      ...sections.actionRequired.rows,
      ...sections.recentlyPaid.rows,
    ];
    return new Map(rows.map((row) => [row.load.id, row]));
  }, [sections]);

  const sectionByLoadId = useMemo(() => {
    const result = new Map<string, BillingSection["key"]>();
    for (const row of sections.upcoming.rows) result.set(row.load.id, "upcoming");
    for (const row of sections.actionRequired.rows) result.set(row.load.id, "actionRequired");
    for (const row of sections.recentlyPaid.rows) result.set(row.load.id, "recentlyPaid");
    return result;
  }, [sections]);
  const deliveries = useMemo(
    () => new Map(deliveryRows.map((delivery) => [delivery.loadId, delivery.sentAt])),
    [deliveryRows]
  );

  const sectionLabel = (key: string): string =>
    key in SECTION_META
      ? SECTION_META[key as keyof typeof SECTION_META].title
      : "outside the payments board";
  const instructions: ScreenReaderInstructions = useMemo(() => ({
    draggable:
      "To open an invoice card, press enter. To pick it up, press space. " +
      "Use the arrow keys to move between payment sections. Press space or enter to drop, or escape to cancel.",
  }), []);
  const announcements: Announcements = useMemo(() => ({
    onDragStart: ({ active }) => `Picked up invoice ${rowByLoadId.get(String(active.id))?.load.loadNumber ?? active.id}.`,
    onDragOver: ({ active, over }) => over
      ? `Invoice ${rowByLoadId.get(String(active.id))?.load.loadNumber ?? active.id} is over ${sectionLabel(String(over.id))}.`
      : `Invoice ${active.id} is outside the payments board.`,
    onDragEnd: ({ active, over }) => over
      ? `Invoice ${rowByLoadId.get(String(active.id))?.load.loadNumber ?? active.id} was dropped on ${sectionLabel(String(over.id))}.`
      : `Invoice ${active.id} was dropped outside the payments board. No change made.`,
    onDragCancel: ({ active }) => `Dragging invoice ${active.id} was cancelled.`,
  }), [rowByLoadId]);

  const handleDragStart = (event: DragStartEvent) => setActiveId(String(event.active.id));
  const handleDragEnd = (event: DragEndEvent) => {
    setActiveId(null);
    const row = rowByLoadId.get(String(event.active.id));
    const from = sectionByLoadId.get(String(event.active.id));
    if (!row || !from) return;
    const overId = event.over ? String(event.over.id) : null;
    const to = overId && overId in SECTION_META
      ? overId as BillingSection["key"]
      : null;
    const decision = resolvePaymentDrop(from, to, row.load.financials?.invoiceStatus);
    applyPaymentDrop(decision, row.load, {
      requestMarkPaid: onRequestMarkPaid,
      showInvalid: (message) => toast.error(message),
    });
  };

  if (isLoading) return <TableSkeleton rows={8} cols={3} />;
  if (error) return <QueryError message={error.message} onRetry={onRetry} />;

  const activeRow = activeId ? rowByLoadId.get(activeId) ?? null : null;
  const activeSection = activeId ? sectionByLoadId.get(activeId) : undefined;

  return (
    <>
    <DndContext
      sensors={sensors}
      collisionDetection={pointerFirstCollision}
      onDragStart={handleDragStart}
      onDragEnd={handleDragEnd}
      onDragCancel={() => setActiveId(null)}
      accessibility={{ announcements, screenReaderInstructions: instructions }}
    >
      {/* Kanban columns (owner decision 2026-07-16): Action Required leads on
          the left, Upcoming center, Recently Paid right — each keeps its own
          row treatment. Stacks to one column below lg (CSS breakpoint, no JS).
          SECTION_ORDER is the single source of render order. */}
      <div className="grid items-start gap-4 lg:grid-cols-3">
        {SECTION_ORDER.map((key) => (
          <PaymentSection
            key={key}
            section={sections[key]}
            onOpenLoad={onOpenLoad}
            canResend={canResend}
            deliveries={deliveries}
            onResend={setReminderLoad}
            canReviewIssues={canReviewIssues}
            onLogCall={setCallLoad}
            onRevert={setRevertLoad}
            onOpenHistory={onOpenHistory}
          />
        ))}
      </div>
      <p className="mt-3 text-xs text-muted-foreground">
        Payments older than {RECENTLY_PAID_WINDOW_DAYS} days remain available in Billing.
      </p>
      <DragOverlay dropAnimation={null}>
        {activeRow && activeSection ? (
          <PaymentCardBody
            row={activeRow}
            showRequiredAction={activeSection === "actionRequired"}
            overlay
          />
        ) : null}
      </DragOverlay>
    </DndContext>
      <InvoiceCallDialog
        open={callLoad !== null}
        onOpenChange={(open) => { if (!open) setCallLoad(null); }}
        loadId={callLoad?.id ?? null}
        loadLabel={callLoad?.loadNumber}
        isPending={logCall.isPending}
        onSubmit={(input) => logCall.mutate(input, {
          onSuccess: (result) => {
            setCallLoad(null);
            toast.success(result.followUpKind ? "Call logged and AR follow-up paused." : "Call logged.");
          },
          onError: (callError) => toast.error(callError.message),
        })}
      />
      <InvoiceReminderDialog
        load={reminderLoad}
        open={reminderLoad !== null}
        onClose={() => setReminderLoad(null)}
      />
      <InvoiceRevertDialog
        load={revertLoad}
        open={revertLoad !== null}
        onClose={() => setRevertLoad(null)}
      />
    </>
  );
}
