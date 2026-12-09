"use client";

/**
 * Per-unit economics (FLT-5) — read-only queries over GET /api/fleet/economics
 * and /api/fleet/[kind]/[id]/economics. Keys hang off `fleetEconomicsKeyRoot`
 * (operational-analytics-keys.ts) so every Load/accessorial/payment write
 * that already calls invalidateOperationalAnalytics refreshes them, and the
 * fuel + work-order hooks invalidate the same root (C-4). staleTime 0: a
 * report is re-read on every mount rather than trusted for 30 s.
 */
import { useQuery } from "@tanstack/react-query";
import { requestJson } from "./request-json";
import { fleetEconomicsKeyRoot } from "./operational-analytics-keys";
import type { DayRange, FleetEconomics, UnitEconomicsRow } from "@/lib/fleet/economics-derive";
import type { FleetUnitKind } from "@/lib/fleet/validation";

export type { DayRange, EconomicsCell, FleetEconomics, UnitEconomicsRow } from "@/lib/fleet/economics-derive";

export const fleetEconomicsKey = (range: DayRange) => [...fleetEconomicsKeyRoot, "fleet", range.from, range.to] as const;
export const unitEconomicsKey = (kind: FleetUnitKind, id: string, range: DayRange) =>
  [...fleetEconomicsKeyRoot, "unit", kind, id, range.from, range.to] as const;

const qs = (range: DayRange) => `from=${encodeURIComponent(range.from)}&to=${encodeURIComponent(range.to)}`;

export function useFleetEconomics(range: DayRange) {
  return useQuery<FleetEconomics>({
    queryKey: fleetEconomicsKey(range),
    queryFn: () => requestJson(`/api/fleet/economics?${qs(range)}`),
    staleTime: 0,
  });
}

export function useUnitEconomics(kind: FleetUnitKind, id: string, range: DayRange) {
  return useQuery<{ row: UnitEconomicsRow }>({
    queryKey: unitEconomicsKey(kind, id, range),
    queryFn: () => requestJson(`/api/fleet/${kind}/${encodeURIComponent(id)}/economics?${qs(range)}`),
    staleTime: 0,
  });
}
