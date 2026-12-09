"use client";

/**
 * DrillDownDrawer — a right-side slide-over that shows the exact loads behind a
 * dashboard number/segment. The caller resolves the subset (via resolveDrill /
 * loadsInAgingBucket / loadsInPipeline in dashboard-metrics) and passes it in;
 * this panel just renders it as a DataTable. Closes on Escape or backdrop click.
 *
 * Money is integer CENTS (AGENTS.md): formatUSD at the edge only; the Amount
 * column sorts on raw cents and the Due/Days column on numeric timestamp.
 */
import * as React from "react";
import { Receipt, X } from "@/components/kit/icons";
import { DataTable, type ColumnDef } from "@/components/kit/data-table";
import { EmptyState } from "@/components/empty-state";
import { Badge } from "@/components/kit/badge";
import { Button } from "@/components/kit/button";
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from "@/components/kit/sheet";
import { formatUSD, toCSVDecimal } from "@/lib/money";
import type { Load } from "@/lib/hooks/use-loads";
import { daysUntilDue, formatDateUTC } from "@/lib/date-utils";
import { dashboardDrillAmount, type DashboardDrillAmount } from "@/lib/dashboard-metrics";

/** Days an open invoice is past due (0 if not yet due / no due date). Rides the
 *  shared dayNumberUTC authority — a raw millisecond diff here used to disagree
 *  by a day with the AR table row that opened this drawer. */
function daysOverdue(due: string | null | undefined, now: number): number {
  const remaining = daysUntilDue(due, new Date(now));
  return remaining != null && remaining < 0 ? -remaining : 0;
}

/** A load's display identifier for the Load # column. Loadboard-imported loads
 *  usually have no `loadNumber` — their order id lives in additionalNotes as
 *  "order <id>". Prefer loadNumber, else that order id, else an em-dash. (Was a
 *  literal "UNLINKED" placeholder, which read like a broken-link error to users;
 *  "—" matches the Broker column and billing-view's empty treatment.) */
function loadRef(l: Load): string {
  if (l.loadNumber) return l.loadNumber;
  const m = (l.additionalNotes ?? "").match(/order\s+([0-9]{4,})/i);
  return m ? `#${m[1]}` : "—";
}

function buildColumns(now: number, amountBasis: DashboardDrillAmount): ColumnDef<Load, unknown>[] {
  return [
    {
      id: "customerName",
      accessorFn: (r) => r.customerName ?? "",
      header: "Broker",
      meta: { mobilePriority: 1 },
      cell: ({ row }) => (
        <span className="text-sm font-medium text-foreground">
          {row.original.customerName || "—"}
        </span>
      ),
    },
    {
      id: "loadNumber",
      accessorFn: (r) => r.loadNumber ?? "",
      header: "Load #",
      cell: ({ row }) => (
        <span className="text-xs font-mono text-muted-foreground">
          {loadRef(row.original)}
        </span>
      ),
    },
    {
      id: "amount",
      accessorFn: (r) => dashboardDrillAmount(r, amountBasis), // raw cents
      header: amountBasis === "openBalance" ? "Open balance" : "Amount",
      sortDescFirst: true,
      // Export the same integer-cent amount shown and sorted in the drawer.
      meta: { className: "text-right", cellClassName: "text-right", export: (r: Load) => toCSVDecimal(dashboardDrillAmount(r, amountBasis)), mobilePriority: 2 },
      cell: ({ row }) => (
        <span className="text-sm font-semibold text-foreground tabular-nums">
          {formatUSD(dashboardDrillAmount(row.original, amountBasis))}
        </span>
      ),
    },
    {
      id: "status",
      accessorFn: (r) => r.financials?.invoiceStatus ?? r.status ?? "",
      header: "Status",
      meta: { mobilePriority: 3 },
      cell: ({ row }) => {
        const s = row.original.financials?.invoiceStatus ?? row.original.status ?? "—";
        return (
          <Badge
            variant={
              s === "Paid"
                ? "success"
                : s === "Sent" || s === "Invoiced"
                ? "info"
                : s === "Overdue" || s === "Cancelled"
                ? "error"
                : "warning"
            }
          >
            {s}
          </Badge>
        );
      },
    },
    {
      id: "due",
      accessorFn: (r) =>
        r.financials?.dueDate ? Date.parse(r.financials.dueDate) : 0, // numeric ts
      header: "Due / Days",
      sortDescFirst: false,
      cell: ({ row }) => {
        const due = row.original.financials?.dueDate;
        const d = daysOverdue(due, now);
        if (!due) return <span className="text-xs text-muted-foreground">—</span>;
        return (
          <div className="flex flex-col">
            <span className="text-xs text-muted-foreground tabular-nums">
              {formatDateUTC(due)}
            </span>
            {d > 0 && (
              /* "past due" (not "overdue"): this drawer is reused for EVERY aging
                 bucket incl. Current (0-30), so a row here can be as little as 1 day
                 late — "past due" is correct for every population; "overdue" would
                 mislead in the 31+-only sense used by the dashboard's Overdue card. */
              <span className="text-xs font-medium text-danger tabular-nums">
                {d}d past due
              </span>
            )}
          </div>
        );
      },
    },
    {
      id: "paymentRef",
      accessorFn: (r) => r.financials?.paymentReference ?? "",
      header: "Payment ref",
      meta: {
        mobilePriority: 5,
        export: (r: Load) => r.financials?.paymentReference ?? "",
      },
      cell: ({ row }) => {
        const ref = row.original.financials?.paymentReference;
        const paid = row.original.financials?.paidDate;
        if (!ref)
          return <span className="text-xs text-muted-foreground">—</span>;
        return (
          <div className="flex flex-col">
            <span className="text-xs tabular-nums">{ref}</span>
            {paid && (
              <span className="text-xs text-muted-foreground tabular-nums">
                paid {formatDateUTC(paid)}
              </span>
            )}
          </div>
        );
      },
    },
  ];
}

export function DrillDownDrawer({
  open,
  onClose,
  title,
  loads,
  amountBasis,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  loads: Load[];
  amountBasis: DashboardDrillAmount;
}) {
  // ONE clock for the day-counts, refreshed while the panel is up. Impure
  // Date.now() can't live in render/useMemo (React Compiler purity); lazy
  // useState init + a slow interval is the sanctioned shape. 5-min ticks keep a
  // long-lived open panel honest across a midnight straddle.
  const [now, setNow] = React.useState(() => Date.now());
  React.useEffect(() => {
    if (!open) return;
    // Refresh immediately on open (async task, not a sync setState-in-effect —
    // a drawer opened days after mount must not show a stale day-count), then
    // tick slowly while open.
    const kick = setTimeout(() => setNow(Date.now()), 0);
    const id = setInterval(() => setNow(Date.now()), 5 * 60 * 1000);
    return () => {
      clearTimeout(kick);
      clearInterval(id);
    };
  }, [open]);
  const columns = React.useMemo(() => buildColumns(now, amountBasis), [now, amountBasis]);

  const total = loads.reduce((s, l) => s + dashboardDrillAmount(l, amountBasis), 0);

  // Sheet (radix Dialog) owns the a11y contract the old hand-rolled shell wired
  // by hand: role="dialog"/aria-modal, focus-in on open + focus-return to the
  // trigger on close, Escape, backdrop-click, and the focus trap. Escape /
  // backdrop / X all route through onOpenChange(false) → onClose. z is raised to
  // the old z-[100]/z-[101] so the panel still covers the dispatch filter
  // popover (z-[60]); the default Sheet z-50 would sit under it.
  return (
    <Sheet open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <SheetContent
        side="right"
        showCloseButton={false}
        overlayClassName="z-[100] backdrop-blur-[2px]"
        className="w-full max-w-2xl sm:w-full sm:max-w-2xl z-[101] p-0 shadow-lg"
      >
        <SheetHeader className="p-6 flex-row items-center justify-between gap-4">
          <div>
            <SheetTitle className="text-lg text-foreground">{title}</SheetTitle>
            <SheetDescription className="mt-1.5 text-xs tabular-nums">
              {loads.length} {loads.length === 1 ? "load" : "loads"} ·{" "}
              {formatUSD(total)}
            </SheetDescription>
          </div>
          <SheetClose asChild>
            <Button
              aria-label="Close panel"
              variant="outline"
              size="icon"
              className="size-9 rounded-md text-muted-foreground"
            >
              <X className="w-5 h-5" weight="light" />
            </Button>
          </SheetClose>
        </SheetHeader>

        <div className="flex-1 overflow-y-auto">
          {/* This Sheet body is already the vertical scroller, so the table
              opts OUT of its own bounded-height scroller (max-h-none) — the
              sticky header pins to THIS container. Without the opt-out we'd get
              a double scrollbar (Sheet body + table container). */}
          <DataTable<Load>
            columns={columns}
            data={loads}
            getRowId={(load) => load.id}
            persistKey="drill-down"
            initialSort={[{ id: "amount", desc: true }]}
            pageSize={25}
            containerClassName="max-h-none"
            emptyState={
              <EmptyState
                icon={Receipt}
                title="No loads"
                description="No loads behind this figure."
              />
            }
          />
        </div>
      </SheetContent>
    </Sheet>
  );
}
