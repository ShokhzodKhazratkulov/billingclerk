"use client";

/**
 * TanStack layer for the fuel ledger. Every mutation invalidates, IN ORDER:
 * (1) fuelKeyRoot — every list and summary variant, (2) fleetUnitsKeyRoot —
 * the unit page's facts, (3) maintenanceSchedulesKeyRoot — a receipt with an
 * odometer is a reading the due-state derivation consumes, (4)
 * fleetEconomicsKeyRoot — fuel is a cost in the per-unit fold, (5)
 * iftaKeyRoot — the worksheet folds purchased gallons by jurisdiction.
 * fuel-invalidation.test.ts pins the order.
 */
import { useMutation, useQuery, useQueryClient, type UseMutationOptions } from "@tanstack/react-query";
import { requestJson } from "./request-json";
import { validDateRange } from "@/lib/date-utils";
import { fleetUnitsKeyRoot } from "./use-fleet-units";
import { maintenanceSchedulesKeyRoot } from "./use-maintenance-schedules";
import { fleetEconomicsKeyRoot, iftaKeyRoot } from "./operational-analytics-keys";
import type { FuelCreateBody, FuelImportBody, FuelListQuery, FuelUpdateBody } from "@/lib/fuel/validation";

export interface FuelWire {
  id: string;
  truckId: string;
  driverId: string | null;
  purchasedOn: string;
  jurisdiction: string;
  productType: string;
  gallonsThousandths: number;
  totalCents: number;
  odometer: number | null;
  vendorName: string | null;
  location: string | null;
  cardRef: string | null;
  receiptRef: string | null;
  notes: string | null;
  source: string;
  importFileName: string | null;
  chargeback: boolean;
  chargebackLineId: string | null;
  voidedAt: string | null;
  voidReason: string | null;
  createdByEmail: string | null;
  createdAt: string;
  updatedAt: string;
}
export type FuelRow = FuelWire & { truck: { id: string; unitNumber: string }; driver: { id: string; name: string } | null };
export interface UnitFuelSummary {
  months: number;
  purchases: number;
  gallonsThousandths: number;
  totalCents: number;
  avgPricePerGallonCents: number | null;
  milesSpan: number | null;
  readingsCount: number;
  mpgHundredths: number | null;
  byMonth: Array<{ month: string; purchases: number; gallonsThousandths: number; totalCents: number }>;
}
export interface FuelImportOutcome {
  inserted: number;
  duplicates: number;
  unresolved: Array<{ rowNumber: number; unitNumber: string; reason: string }>;
}
export type FuelListInput = Omit<FuelListQuery, "take" | "cursor" | "includeVoided"> & { includeVoided?: boolean };

export const fuelKeyRoot = ["fuel"] as const;
export const fuelListKey = (q: FuelListInput) => [...fuelKeyRoot, "list", q] as const;
export const fuelUnitSummaryKey = (truckId: string, months: number) => [...fuelKeyRoot, "summary", truckId, months] as const;

function listHref(q: FuelListInput): string {
  const p = new URLSearchParams();
  if (q.truckId) p.set("truckId", q.truckId);
  if (q.driverId) p.set("driverId", q.driverId);
  if (q.jurisdiction) p.set("jurisdiction", q.jurisdiction);
  if (q.from) p.set("from", q.from);
  if (q.to) p.set("to", q.to);
  if (q.includeVoided) p.set("includeVoided", "1");
  p.set("take", "200");
  return `/api/fuel?${p.toString()}`;
}

export function useFuel(q: FuelListInput) {
  return useQuery<{ items: FuelRow[]; nextCursor: string | null }>({ queryKey: fuelListKey(q), queryFn: () => requestJson(listHref(q)), enabled: validDateRange(q.from, q.to) });
}
export function useUnitFuelSummary(truckId: string, months = 12) {
  return useQuery<UnitFuelSummary>({ queryKey: fuelUnitSummaryKey(truckId, months), queryFn: () => requestJson(`/api/fuel/units/${encodeURIComponent(truckId)}/summary?months=${months}`), enabled: Boolean(truckId) });
}

type Extras<TData, TVars> = Omit<UseMutationOptions<TData, Error, TVars>, "mutationFn">;
function send<T>(url: string, method: string, body?: unknown): Promise<T> {
  return requestJson<T>(url, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
}
function useFuelMutation<TData, TVars>(mutationFn: (vars: TVars) => Promise<TData>, options?: Extras<TData, TVars>) {
  const qc = useQueryClient();
  const { onSuccess, ...rest } = options ?? {};
  return useMutation<TData, Error, TVars>({
    mutationFn,
    onSuccess: (...args) => {
      qc.invalidateQueries({ queryKey: fuelKeyRoot });
      qc.invalidateQueries({ queryKey: fleetUnitsKeyRoot });
      qc.invalidateQueries({ queryKey: maintenanceSchedulesKeyRoot });
      qc.invalidateQueries({ queryKey: fleetEconomicsKeyRoot });
      qc.invalidateQueries({ queryKey: iftaKeyRoot }); // the worksheet folds purchased gallons
      onSuccess?.(...args);
    },
    ...rest,
  });
}
export function useCreateFuel(options?: Extras<{ row: FuelWire }, FuelCreateBody>) {
  return useFuelMutation<{ row: FuelWire }, FuelCreateBody>((body) => send("/api/fuel", "POST", body), options);
}
export function useUpdateFuel(options?: Extras<{ row: FuelWire }, { id: string; patch: FuelUpdateBody }>) {
  return useFuelMutation<{ row: FuelWire }, { id: string; patch: FuelUpdateBody }>(({ id, patch }) => send(`/api/fuel/${encodeURIComponent(id)}`, "PATCH", patch), options);
}
export function useVoidFuel(options?: Extras<{ row: FuelWire }, { id: string; reason: string | null }>) {
  return useFuelMutation<{ row: FuelWire }, { id: string; reason: string | null }>(({ id, reason }) => send(`/api/fuel/${encodeURIComponent(id)}`, "DELETE", { reason }), options);
}
export function useImportFuel(options?: Extras<FuelImportOutcome, FuelImportBody>) {
  return useFuelMutation<FuelImportOutcome, FuelImportBody>((body) => send("/api/fuel/import", "POST", body), options);
}
