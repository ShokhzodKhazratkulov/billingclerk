/**
 * The printable work-order sheet (FLT-2′; REF 286's "Maintenance Invoice
 * keyed to VIN/Unit#"). Screen + print-to-PDF are the SAME artifact
 * (.print-document rules in globals.css, shared with the invoice and the
 * statement). Pure presentational: no fetching, no money math — every
 * amount is integer cents rendered through formatUSD, every day through
 * formatDateUTC. Layout is a div grid, not a <table> (NO_BARE_TABLE).
 */
import * as React from "react";
import { formatUSD } from "@/lib/money";
import { formatDateUTC } from "@/lib/date-utils";
import type { WorkOrderDetail } from "@/lib/hooks/use-work-orders";
import { serviceLabel } from "@/lib/maintenance/service-catalog";
import { lineTotalLabel, quantityLabel, workOrderStatusBadge, workOrderUnitLabel } from "@/lib/maintenance/view";

const DASH = "—";
function Meta({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex flex-col">
      <span className="text-[11px] uppercase tracking-wide text-muted-foreground">{label}</span>
      <span className="text-[13px] leading-5">{value ?? DASH}</span>
    </div>
  );
}

export function WorkOrderDocument({ order, companyName, unitVin }: { order: WorkOrderDetail; companyName: string; unitVin: string | null }) {
  const status = workOrderStatusBadge(order.status);
  return (
    <article className="print-document rounded-lg border border-border bg-background p-8 text-foreground">
      <header className="flex items-start justify-between border-b border-border pb-6 break-inside-avoid">
        <div>
          <p className="text-lg font-semibold">{companyName}</p>
          <p className="text-[13px] text-muted-foreground">Maintenance work order</p>
        </div>
        <div className="text-right">
          <p className="text-2xl font-semibold tracking-tight">{order.number}</p>
          <p className="text-[13px] text-muted-foreground">{status.label}{order.voidReason ? ` — ${order.voidReason}` : ""}</p>
        </div>
      </header>
      <section className="grid grid-cols-2 gap-x-8 gap-y-3 border-b border-border py-6 sm:grid-cols-4 break-inside-avoid">
        <Meta label="Unit" value={workOrderUnitLabel(order)} />
        <Meta label="VIN" value={unitVin ? <span className="font-mono">{unitVin}</span> : null} />
        <Meta label="Opened" value={formatDateUTC(order.openedOn)} />
        <Meta label="Completed" value={order.completedOn ? formatDateUTC(order.completedOn) : null} />
        <Meta label="Odometer at open" value={order.odometerAtOpen === null ? null : `${order.odometerAtOpen.toLocaleString()} mi`} />
        <Meta label="Odometer at close" value={order.odometerAtClose === null ? null : `${order.odometerAtClose.toLocaleString()} mi`} />
        <Meta label="Engine hours" value={[order.engineHoursAtOpen, order.engineHoursAtClose].some((h) => h !== null) ? `${order.engineHoursAtOpen ?? DASH} → ${order.engineHoursAtClose ?? DASH}` : null} />
        <Meta label="Vendor / shop" value={order.vendorName ? `${order.vendorName}${order.vendorInvoiceNumber ? ` · #${order.vendorInvoiceNumber}` : ""}` : null} />
      </section>
      <section className="py-6">
        <p className="mb-3 text-[13px] font-medium">{order.summary}</p>
        <div role="table" aria-label="Lines" className="text-[13px]">
          <div role="row" className="grid grid-cols-[1fr_80px_100px_110px] gap-2 border-b border-border pb-1 text-[11px] uppercase tracking-wide text-muted-foreground">
            <span role="columnheader">Description</span><span role="columnheader" className="text-right">Qty</span><span role="columnheader" className="text-right">Unit</span><span role="columnheader" className="text-right">Amount</span>
          </div>
          {order.lines.length === 0 ? <p className="py-3 text-muted-foreground">No lines.</p> : null}
          {order.lines.map((line) => (
            <div role="row" key={line.id} className="grid grid-cols-[1fr_80px_100px_110px] gap-2 border-b border-border/60 py-1.5">
              <span role="cell">
                <span className="mr-2 rounded bg-muted px-1 text-[11px]">{line.kind}</span>{line.description}
                {line.serviceKey ? <span className="block text-[11px] text-muted-foreground">{serviceLabel(line.serviceKey)}</span> : null}
              </span>
              <span role="cell" className="text-right tabular-nums">{quantityLabel(line)}</span>
              <span role="cell" className="text-right tabular-nums">{formatUSD(line.unitCents)}</span>
              <span role="cell" className="text-right tabular-nums">{lineTotalLabel(line)}</span>
            </div>
          ))}
          <div role="row" className="grid grid-cols-[1fr_80px_100px_110px] gap-2 pt-2 font-semibold">
            <span role="cell" className="col-span-3 text-right">Total</span>
            <span role="cell" className="text-right tabular-nums">{formatUSD(order.totalCents)}</span>
          </div>
        </div>
      </section>
      {order.defects.length > 0 ? (
        <section className="border-t border-border py-6 text-[13px] break-inside-avoid">
          <p className="mb-2 font-medium">DVIR defects on this order</p>
          <ul className="space-y-1">
            {order.defects.map((d) => (
              <li key={d.id}>
                {formatDateUTC(d.inspection.shiftDate)} · {d.sectionKey} / {d.itemKey} · {d.severity} · {d.status}
                {d.note ? ` — ${d.note}` : ""} ({d.inspection.driver.name})
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {order.notes ? <section className="border-t border-border py-6 text-[13px] whitespace-pre-wrap">{order.notes}</section> : null}
      <footer className="grid grid-cols-2 gap-8 border-t border-border pt-10 text-[12px] text-muted-foreground break-inside-avoid">
        <div className="border-t border-foreground pt-1">Technician</div>
        <div className="border-t border-foreground pt-1">Authorized by{order.createdByEmail ? ` · opened by ${order.createdByEmail}` : ""}</div>
      </footer>
    </article>
  );
}
