"use client";

/**
 * TanStack layer for preventive-maintenance schedules (FLT-4′). Every
 * mutation invalidates, IN ORDER: (1) maintenanceSchedulesKeyRoot — every
 * list variant (the list carries the DERIVED status), (2) fleetUnitsKeyRoot
 * — the /fleet strip and list fold schedule attention per unit. Work-order
 * mutations invalidate this root too (use-work-orders.ts): a completion
 * advances a baseline.
 */
import { useMutation, useQuery, useQueryClient, type UseMutationOptions } from "@tanstack/react-query";
import { requestJson } from "./request-json";
import { fleetUnitsKeyRoot } from "./use-fleet-units";
import type { ScheduleStatus } from "@/lib/maintenance/schedules-derive";
import type { ScheduleCreateBody, ScheduleListQuery, ScheduleServiceInput, ScheduleUpdateBody } from "@/lib/maintenance/schedules-validation";

export interface ScheduleWire {
  id: string;
  truckId: string | null;
  trailerId: string | null;
  serviceKey: string;
  label: string | null;
  intervalMiles: number | null;
  intervalDays: number | null;
  lastServiceOn: string | null;
  lastServiceOdometer: number | null;
  lastWorkOrderId: string | null;
  active: boolean;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
  truck: { id: string; unitNumber: string } | null;
  trailer: { id: string; unitNumber: string } | null;
  lastWorkOrder: { id: string; number: string } | null;
  status: ScheduleStatus;
}
export type ScheduleListInput = Omit<ScheduleListQuery, "includeInactive"> & { includeInactive?: boolean };

export const maintenanceSchedulesKeyRoot = ["maintenance-schedules"] as const;
export const maintenanceSchedulesListKey = (q: ScheduleListInput) => [...maintenanceSchedulesKeyRoot, "list", q] as const;

function listHref(q: ScheduleListInput): string {
  const params = new URLSearchParams();
  if (q.truckId) params.set("truckId", q.truckId);
  if (q.trailerId) params.set("trailerId", q.trailerId);
  if (q.state) params.set("state", q.state);
  if (q.includeInactive) params.set("includeInactive", "1");
  const qs = params.toString();
  return `/api/maintenance/schedules${qs ? `?${qs}` : ""}`;
}

export function useMaintenanceSchedules(q: ScheduleListInput, options?: { enabled?: boolean }) {
  return useQuery<{ items: ScheduleWire[] }>({ queryKey: maintenanceSchedulesListKey(q), queryFn: () => requestJson(listHref(q)), enabled: options?.enabled ?? true, staleTime: 60_000 });
}

type Extras<TData, TVars> = Omit<UseMutationOptions<TData, Error, TVars>, "mutationFn">;
function send<T>(url: string, method: string, body?: unknown): Promise<T> {
  return requestJson<T>(url, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
}
function useScheduleMutation<TData, TVars>(mutationFn: (vars: TVars) => Promise<TData>, options?: Extras<TData, TVars>) {
  const qc = useQueryClient();
  const { onSuccess, ...rest } = options ?? {};
  return useMutation<TData, Error, TVars>({
    mutationFn,
    onSuccess: (...args) => {
      qc.invalidateQueries({ queryKey: maintenanceSchedulesKeyRoot });
      qc.invalidateQueries({ queryKey: fleetUnitsKeyRoot });
      onSuccess?.(...args);
    },
    ...rest,
  });
}
type Result = { schedule: Omit<ScheduleWire, "status" | "truck" | "trailer" | "lastWorkOrder"> };
export function useCreateSchedule(options?: Extras<Result, ScheduleCreateBody>) {
  return useScheduleMutation<Result, ScheduleCreateBody>((body) => send("/api/maintenance/schedules", "POST", body), options);
}
export function useUpdateSchedule(options?: Extras<Result, { id: string; patch: ScheduleUpdateBody }>) {
  return useScheduleMutation<Result, { id: string; patch: ScheduleUpdateBody }>(({ id, patch }) => send(`/api/maintenance/schedules/${encodeURIComponent(id)}`, "PATCH", patch), options);
}
export function useMarkScheduleServiced(options?: Extras<Result, { id: string; input: ScheduleServiceInput }>) {
  return useScheduleMutation<Result, { id: string; input: ScheduleServiceInput }>(({ id, input }) => send(`/api/maintenance/schedules/${encodeURIComponent(id)}/service`, "POST", input), options);
}
