/**
 * Pure projections for work orders: status badge, unit label, money and
 * quantity display. Human identifiers only (C-63); the stored totalCents is
 * rendered AS STORED (server-derived, C-2). ZERO-SERVER-IMPORT.
 */
import { formatUSD } from "@/lib/money";
import { formatDateUTC } from "@/lib/date-utils";
import { formatQuantity, lineCents } from "./derive";
import { WORK_ORDER_STATUS_LABELS, isWorkOrderStatus, type WorkOrderStatus } from "./vocabulary";

export type WorkOrderBadgeVariant = "neutral" | "success" | "info" | "warning" | "error";

export const WORK_ORDER_STATUS_BADGE: Readonly<Record<WorkOrderStatus, WorkOrderBadgeVariant>> = {
  Open: "info",
  InProgress: "warning",
  Completed: "success",
  Voided: "neutral",
};

export function workOrderStatusBadge(status: string): { variant: WorkOrderBadgeVariant; label: string } {
  if (isWorkOrderStatus(status)) return { variant: WORK_ORDER_STATUS_BADGE[status], label: WORK_ORDER_STATUS_LABELS[status] };
  return { variant: "neutral", label: status };
}

export interface WorkOrderUnitLike {
  truck: { id: string; unitNumber: string } | null;
  trailer: { id: string; unitNumber: string } | null;
}
/** "Truck 101" / "Trailer T-4" — never a cuid. */
export function workOrderUnitLabel(row: WorkOrderUnitLike): string {
  if (row.truck) return `Truck ${row.truck.unitNumber}`;
  if (row.trailer) return `Trailer ${row.trailer.unitNumber}`;
  return "—";
}
export function workOrderUnitHref(row: WorkOrderUnitLike): string | null {
  if (row.truck) return `/fleet/truck/${encodeURIComponent(row.truck.id)}`;
  if (row.trailer) return `/fleet/trailer/${encodeURIComponent(row.trailer.id)}`;
  return null;
}

export function totalLabel(totalCents: number): string {
  return formatUSD(totalCents);
}
export function openedOnLabel(openedOn: string | Date): string {
  return formatDateUTC(openedOn);
}
export function lineTotalLabel(line: { quantityHundredths: number; unitCents: number }): string {
  return formatUSD(lineCents(line));
}
export function quantityLabel(line: { quantityHundredths: number; kind: string }): string {
  const q = formatQuantity(line.quantityHundredths);
  return line.kind === "Labor" ? `${q} h` : q;
}
