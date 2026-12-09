"use client";

/**
 * TanStack layer for work orders (FLT-2′). Reads/writes go through
 * /api/maintenance/*; a component never calls fetch. Every mutation
 * invalidates, IN THIS ORDER: (1) the open order's workOrderKey when an id
 * is bound, (2) workOrdersKeyRoot — every list variant, the unit cost
 * history and the open-defect picker hang off it (the LIST carries the
 * server-derived total, C-4), (3) fleetUnitsKeyRoot — the /fleet strip and
 * unit page count open defects and (FLT-4′) maintenance due, which a
 * completion changes, (4) maintenanceSchedulesKeyRoot — a completion advances
 * a schedule's baseline (FLT-4′). work-orders-invalidation.test.ts pins the order.
 */
import { useMutation, useQuery, useQueryClient, type UseMutationOptions } from "@tanstack/react-query";
import { requestJson } from "./request-json";
import { fleetUnitsKeyRoot } from "./use-fleet-units";
import { maintenanceSchedulesKeyRoot } from "./use-maintenance-schedules";
import { fleetEconomicsKeyRoot } from "./operational-analytics-keys";
import type { FleetUnitKind } from "@/lib/fleet/validation";
import type { WorkOrderStatus } from "@/lib/maintenance/vocabulary";
import type {
  WorkOrderCreateInput, WorkOrderLineCreateInput, WorkOrderLineUpdateInput, WorkOrderListQuery, WorkOrderStatusBody, WorkOrderUpdateInput,
} from "@/lib/maintenance/validation";

export interface WorkOrderUnitRef { id: string; unitNumber: string }

export interface WorkOrderWire {
  id: string;
  number: string;
  truckId: string | null;
  trailerId: string | null;
  status: WorkOrderStatus;
  openedOn: string;
  completedOn: string | null;
  odometerAtOpen: number | null;
  odometerAtClose: number | null;
  engineHoursAtOpen: number | null;
  engineHoursAtClose: number | null;
  summary: string;
  vendorName: string | null;
  vendorInvoiceNumber: string | null;
  notes: string | null;
  totalCents: number;
  voidedAt: string | null;
  voidReason: string | null;
  createdByEmail: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
}
export type WorkOrderRow = WorkOrderWire & {
  truck: WorkOrderUnitRef | null;
  trailer: WorkOrderUnitRef | null;
  _count: { lines: number; defects: number };
};
export interface WorkOrderLineWire {
  id: string;
  workOrderId: string;
  kind: string;
  serviceKey: string | null;
  description: string;
  quantityHundredths: number;
  unitCents: number;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}
export interface WorkOrderDefectWire {
  id: string;
  sectionKey: string;
  itemKey: string;
  severity: string;
  status: string;
  note: string | null;
  reportedAt: string;
  resolvedAt: string | null;
  inspection: { id: string; shiftDate: string; type: string; driver: { name: string } };
}
export type WorkOrderDetail = WorkOrderWire & {
  truck: WorkOrderUnitRef | null;
  trailer: WorkOrderUnitRef | null;
  lines: WorkOrderLineWire[];
  defects: WorkOrderDefectWire[];
};
export interface UnitCostHistory {
  months: Array<{ month: string; count: number; totalCents: number }>;
  windowCents: number;
  windowCount: number;
  lifetimeCents: number;
  lifetimeCount: number;
  openCount: number;
}
export interface OpenDefectOption {
  id: string; sectionKey: string; itemKey: string; severity: string; status: string; note: string | null;
  reportedAt: string; shiftDate: string; driverName: string;
}

export type WorkOrderListInput = Omit<WorkOrderListQuery, "take" | "cursor" | "includeVoided"> & { includeVoided?: boolean };

// --- keys -------------------------------------------------------------------
export const workOrdersKeyRoot = ["work-orders"] as const;
export const workOrdersListKey = (q: WorkOrderListInput) => [...workOrdersKeyRoot, "list", q] as const;
export const workOrderKey = (id: string) => [...workOrdersKeyRoot, "order", id] as const;
export const unitCostsKey = (kind: FleetUnitKind, id: string, months: number) => [...workOrdersKeyRoot, "costs", kind, id, months] as const;
export const openDefectsKey = (kind: FleetUnitKind, id: string) => [...workOrdersKeyRoot, "open-defects", kind, id] as const;

function listHref(q: WorkOrderListInput): string {
  const params = new URLSearchParams();
  if (q.status) params.set("status", q.status);
  if (q.truckId) params.set("truckId", q.truckId);
  if (q.trailerId) params.set("trailerId", q.trailerId);
  if (q.from) params.set("from", q.from);
  if (q.to) params.set("to", q.to);
  if (q.includeVoided) params.set("includeVoided", "1");
  params.set("take", "100");
  return `/api/maintenance/work-orders?${params.toString()}`;
}
const orderHref = (id: string) => `/api/maintenance/work-orders/${encodeURIComponent(id)}`;

// --- reads ------------------------------------------------------------------
export function useWorkOrders(q: WorkOrderListInput) {
  return useQuery<{ items: WorkOrderRow[]; nextCursor: string | null }>({ queryKey: workOrdersListKey(q), queryFn: () => requestJson(listHref(q)) });
}
export function useWorkOrder(id: string | null) {
  return useQuery<{ order: WorkOrderDetail }>({ queryKey: workOrderKey(id ?? ""), queryFn: () => requestJson(orderHref(id!)), enabled: Boolean(id) });
}
export function useUnitCosts(kind: FleetUnitKind, id: string, months = 12) {
  return useQuery<UnitCostHistory>({
    queryKey: unitCostsKey(kind, id, months),
    queryFn: () => requestJson(`/api/maintenance/units/${kind}/${encodeURIComponent(id)}/costs?months=${months}`),
    enabled: Boolean(id),
  });
}
export function useOpenDefects(kind: FleetUnitKind | null, id: string | null) {
  return useQuery<{ items: OpenDefectOption[] }>({
    queryKey: openDefectsKey(kind ?? "truck", id ?? ""),
    queryFn: () => requestJson(`/api/maintenance/units/${kind}/${encodeURIComponent(id!)}/open-defects`),
    enabled: Boolean(kind && id),
  });
}
export function workOrderPrintHref(id: string): string {
  return `/fleet/work-orders/${encodeURIComponent(id)}/print`;
}

// --- mutations ---------------------------------------------------------------
type Extras<TData, TVars> = Omit<UseMutationOptions<TData, Error, TVars>, "mutationFn">;
function send<T>(url: string, method: string, body?: unknown): Promise<T> {
  return requestJson<T>(url, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
}
function useWorkOrderMutation<TData, TVars>(id: string | null, mutationFn: (vars: TVars) => Promise<TData>, options?: Extras<TData, TVars>) {
  const qc = useQueryClient();
  const { onSuccess, ...rest } = options ?? {};
  return useMutation<TData, Error, TVars>({
    mutationFn,
    onSuccess: (...args) => {
      if (id) qc.invalidateQueries({ queryKey: workOrderKey(id) });
      qc.invalidateQueries({ queryKey: workOrdersKeyRoot });
      qc.invalidateQueries({ queryKey: fleetUnitsKeyRoot });
      qc.invalidateQueries({ queryKey: maintenanceSchedulesKeyRoot });
      qc.invalidateQueries({ queryKey: fleetEconomicsKeyRoot });
      onSuccess?.(...args);
    },
    ...rest,
  });
}

export function useCreateWorkOrder(options?: Extras<{ order: WorkOrderWire }, WorkOrderCreateInput>) {
  return useWorkOrderMutation<{ order: WorkOrderWire }, WorkOrderCreateInput>(null, (body) => send("/api/maintenance/work-orders", "POST", body), options);
}
export function useUpdateWorkOrder(id: string, options?: Extras<{ order: WorkOrderWire }, WorkOrderUpdateInput>) {
  return useWorkOrderMutation<{ order: WorkOrderWire }, WorkOrderUpdateInput>(id, (body) => send(orderHref(id), "PATCH", body), options);
}
export function useAddWorkOrderLine(id: string, options?: Extras<{ line: WorkOrderLineWire; order: WorkOrderWire }, WorkOrderLineCreateInput>) {
  return useWorkOrderMutation<{ line: WorkOrderLineWire; order: WorkOrderWire }, WorkOrderLineCreateInput>(id, (body) => send(`${orderHref(id)}/lines`, "POST", body), options);
}
export function useUpdateWorkOrderLine(id: string, options?: Extras<{ line: WorkOrderLineWire; order: WorkOrderWire }, { lineId: string; patch: WorkOrderLineUpdateInput }>) {
  return useWorkOrderMutation<{ line: WorkOrderLineWire; order: WorkOrderWire }, { lineId: string; patch: WorkOrderLineUpdateInput }>(
    id, ({ lineId, patch }) => send(`${orderHref(id)}/lines/${encodeURIComponent(lineId)}`, "PATCH", patch), options
  );
}
export function useRemoveWorkOrderLine(id: string, options?: Extras<{ order: WorkOrderWire }, string>) {
  return useWorkOrderMutation<{ order: WorkOrderWire }, string>(id, (lineId) => send(`${orderHref(id)}/lines/${encodeURIComponent(lineId)}`, "DELETE"), options);
}
export function useWorkOrderStatusAction(id: string, options?: Extras<{ order: WorkOrderWire; repairedDefectIds: string[] }, WorkOrderStatusBody>) {
  return useWorkOrderMutation<{ order: WorkOrderWire; repairedDefectIds: string[] }, WorkOrderStatusBody>(id, (body) => send(`${orderHref(id)}/status`, "POST", body), options);
}
export function useLinkWorkOrderDefect(id: string, options?: Extras<{ order: WorkOrderWire; defectId: string }, { defectId: string; link: boolean }>) {
  return useWorkOrderMutation<{ order: WorkOrderWire; defectId: string }, { defectId: string; link: boolean }>(
    id, ({ defectId, link }) => send(`${orderHref(id)}/defects`, link ? "POST" : "DELETE", { defectId }), options
  );
}
