"use client";

/**
 * TanStack layer for the /fleet workspace (FLT-9, Wave D). Reads/writes go
 * through /api/fleet/units, /api/fleet/summary and /api/fleet/[kind]/[id]*;
 * a component never calls fetch. The dispatch SELECTOR keeps its own key
 * (`fleetKey`, use-fleet.ts) and thinner payload.
 *
 * C-4 — every mutation invalidates, IN THIS ORDER: (1) the open unit's
 * fleetUnitKey, (2) fleetUnitsKeyRoot — the list, the summary strip and the
 * unit's inspections all hang off it, (3) fleetKey — the dispatch selector
 * shows unit number and status, (4) driversKey — the drivers list embeds
 * `truck.status` / `truck.archivedAt`. Archive/restore ALSO invalidates
 * complianceExpiringKeyRoot: the expiring reader drops a retired unit's
 * documents (compliance-expiring.ts), so the badge and the compliance page
 * would otherwise keep counting them. fleet-units-invalidation.test.ts pins
 * the ordered list.
 */
import { useMutation, useQuery, useQueryClient, type UseMutationOptions } from "@tanstack/react-query";
import { requestJson } from "./request-json";
import { fleetKey } from "./use-fleet";
import { driversKey } from "./use-loads";
import { complianceExpiringKeyRoot } from "./use-compliance";
import type { FleetUnitKind, TrailerPatchInput, TruckPatchInput } from "@/lib/fleet/validation";

export interface UnitDriverRef { id: string; name: string }
export interface UnitDocsAttention { due: number; expired: number }
export interface UnitMaintenanceAttention { overdue: number; dueSoon: number }

interface UnitCommon {
  id: string;
  unitNumber: string;
  vin: string | null;
  year: number | null;
  make: string | null;
  model: string | null;
  licensePlate: string | null;
  plateState: string | null;
  status: string;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}
export interface TruckWire extends UnitCommon {
  ownershipType: string | null;
  odometer: number | null;
}
export interface TrailerWire extends UnitCommon {
  trailerType: string;
  nominalVehicleCapacity: number;
  maxCargoWeightLbs: number | null;
  enclosed: boolean;
  inoperableCapable: boolean;
}
interface RowDerived { drivers: UnitDriverRef[]; openDefects: number; docs: UnitDocsAttention; maintenance: UnitMaintenanceAttention }
export type FleetTruckRow = TruckWire & RowDerived & { kind: "truck" };
export type FleetTrailerRow = TrailerWire & RowDerived & { kind: "trailer" };
export type FleetUnitRow = FleetTruckRow | FleetTrailerRow;

export interface FleetUnitsResponse {
  trucks: FleetTruckRow[];
  trailers: FleetTrailerRow[];
  docsTruncated: boolean;
}

export interface FleetSummary {
  activeTrucks: number;
  activeTrailers: number;
  outOfService: number;
  archived: number;
  openDefects: number;
  docsDue: number;
  docsExpired: number;
  docsTruncated: boolean;
  maintenanceOverdue: number;
  maintenanceDueSoon: number;
}

export interface UnitInspectionStats {
  last30Days: number;
  last: {
    id: string; type: string; shiftDate: string; safeToOperate: boolean; hasDefects: boolean;
    odometer: number | null; driverName: string;
  } | null;
  latestOdometer: { miles: number; shiftDate: string } | null;
}

export type FleetUnitDetail =
  | { kind: "truck"; unit: TruckWire; derived: { drivers: UnitDriverRef[]; openDefects: number }; inspections: UnitInspectionStats; docs: UnitDocsAttention }
  | { kind: "trailer"; unit: TrailerWire; derived: { drivers: UnitDriverRef[]; openDefects: number }; inspections: UnitInspectionStats; docs: UnitDocsAttention };

export interface UnitInspectionRow {
  id: string;
  type: string;
  shiftDate: string;
  driverName: string;
  odometer: number | null;
  durationSec: number;
  hasDefects: boolean;
  safeToOperate: boolean;
  openDefects: number;
  status: string;
}

// --- query keys -------------------------------------------------------------
export const fleetUnitsKeyRoot = ["fleet-units"] as const;
export const fleetUnitsListKey = (includeArchived: boolean) => [...fleetUnitsKeyRoot, "list", includeArchived] as const;
export const fleetSummaryKey = [...fleetUnitsKeyRoot, "summary"] as const;
export const fleetUnitKey = (kind: FleetUnitKind, id: string) => [...fleetUnitsKeyRoot, "unit", kind, id] as const;
export const fleetUnitInspectionsKey = (kind: FleetUnitKind, id: string, days: number) =>
  [...fleetUnitsKeyRoot, "inspections", kind, id, days] as const;

const unitHref = (kind: FleetUnitKind, id: string) => `/api/fleet/${kind}/${encodeURIComponent(id)}`;

// --- reads ------------------------------------------------------------------
export function useFleetUnits(includeArchived: boolean) {
  return useQuery<FleetUnitsResponse>({
    queryKey: fleetUnitsListKey(includeArchived),
    queryFn: () => requestJson(`/api/fleet/units${includeArchived ? "?includeArchived=1" : ""}`),
  });
}

export function useFleetSummary() {
  return useQuery<FleetSummary>({ queryKey: fleetSummaryKey, queryFn: () => requestJson("/api/fleet/summary") });
}

export function useFleetUnit(kind: FleetUnitKind, id: string) {
  return useQuery<FleetUnitDetail>({
    queryKey: fleetUnitKey(kind, id),
    queryFn: () => requestJson(unitHref(kind, id)),
    enabled: Boolean(id),
  });
}

export function useUnitInspections(kind: FleetUnitKind, id: string, days: number) {
  return useQuery<{ items: UnitInspectionRow[]; truncated: boolean }>({
    queryKey: fleetUnitInspectionsKey(kind, id, days),
    queryFn: () => requestJson(`${unitHref(kind, id)}/inspections?days=${days}`),
    enabled: Boolean(id),
  });
}

// --- mutations ---------------------------------------------------------------
type Extras<TData, TVars> = Omit<UseMutationOptions<TData, Error, TVars>, "mutationFn">;
export type FleetUnitPatch = TruckPatchInput | TrailerPatchInput;
export interface UnitMutationResult { kind: FleetUnitKind; unit: TruckWire | TrailerWire }

function patchJson<T>(url: string, body: unknown): Promise<T> {
  return requestJson<T>(url, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
}

export function useUpdateFleetUnit(kind: FleetUnitKind, id: string, options?: Extras<UnitMutationResult, FleetUnitPatch>) {
  const qc = useQueryClient();
  const { onSuccess, ...rest } = options ?? {};
  return useMutation<UnitMutationResult, Error, FleetUnitPatch>({
    mutationFn: (patch) => patchJson(unitHref(kind, id), patch),
    onSuccess: (...args) => {
      qc.invalidateQueries({ queryKey: fleetUnitKey(kind, id) });
      qc.invalidateQueries({ queryKey: fleetUnitsKeyRoot });
      qc.invalidateQueries({ queryKey: fleetKey });
      qc.invalidateQueries({ queryKey: driversKey });
      onSuccess?.(...args);
    },
    ...rest,
  });
}

export function useSetFleetUnitArchived(kind: FleetUnitKind, id: string, options?: Extras<UnitMutationResult, boolean>) {
  const qc = useQueryClient();
  const { onSuccess, ...rest } = options ?? {};
  return useMutation<UnitMutationResult, Error, boolean>({
    mutationFn: (archived) => patchJson(`${unitHref(kind, id)}/archive`, { archived }),
    onSuccess: (...args) => {
      qc.invalidateQueries({ queryKey: fleetUnitKey(kind, id) });
      qc.invalidateQueries({ queryKey: fleetUnitsKeyRoot });
      qc.invalidateQueries({ queryKey: fleetKey });
      qc.invalidateQueries({ queryKey: driversKey });
      qc.invalidateQueries({ queryKey: complianceExpiringKeyRoot });
      onSuccess?.(...args);
    },
    ...rest,
  });
}
