"use client";

/**
 * TanStack Query data layer for fleet assets (Trip Operations PR 1.2).
 *
 * GET /api/fleet returns the whole live fleet in one payload; POST /api/fleet
 * inline-creates one truck or one trailer. Edits and retirement live on the
 * /fleet workspace's own routes and hook (use-fleet-units.ts, FLT-9), which
 * invalidate `fleetKey` so this selector never shows a stale unit number or
 * status.
 *
 * C-4 — ONE query key, no `?q=` variants. The route accepts a search param but
 * this layer never sends it: a debounced query in the key mints a cache entry
 * per keystroke, and an inline create would then have to invalidate all of
 * them or leave stale lists behind. Filtering happens in memory instead
 * (lib/fleet-selection.ts), so `fleetKey` is the single entry a create must
 * invalidate and there is no variant to miss.
 *
 * Money note: there is none here. Fleet assets carry capacities and weights,
 * never currency.
 */

import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationOptions,
} from "@tanstack/react-query";
import { requestJson } from "./request-json";
import type { FleetAssets } from "@/lib/fleet-selection";
import type { FleetCreateInput } from "@/lib/fleet-create-schema";

export const fleetKey = ["fleet"] as const;

/** What POST /api/fleet returns: the minted row, tagged with which kind it is. */
export type FleetCreateResult =
  | { kind: "truck"; id: string; unitNumber: string }
  | { kind: "trailer"; id: string; unitNumber: string; nominalVehicleCapacity: number };

/**
 * useFleet — GET /api/fleet -> { trucks, trailers }.
 *
 * No `initialData`. Seeding an empty shape here would combine with the global
 * 30s staleTime (providers.tsx) to mark it FRESH and skip the mount fetch, so
 * the selector would sit empty for up to half a minute — the same trap
 * documented on useDrivers. Callers default in the destructure instead.
 */
export function useFleet(options?: { enabled?: boolean }) {
  return useQuery<FleetAssets>({
    queryKey: fleetKey,
    queryFn: () => requestJson<FleetAssets>("/api/fleet"),
    enabled: options?.enabled ?? true,
  });
}

type MutationExtras<TVars, TData> = Omit<
  UseMutationOptions<TData, Error, TVars>,
  "mutationFn"
>;

/**
 * useCreateFleetAsset — POST /api/fleet, one truck or one trailer.
 *
 * The body is `fleetCreateSchema`'s discriminated union, so the caller's `kind`
 * decides which fields are required — a trailer MUST carry
 * nominalVehicleCapacity (plan item P-1, and NOT NULL in the column).
 *
 * The server enforces `requireRole(["admin","dispatcher"])` on this endpoint
 * (C-2: hiding the button is not a permission). A refused create arrives here
 * as a thrown Error carrying the server's message, via requestJson.
 */
export function useCreateFleetAsset(
  options?: MutationExtras<FleetCreateInput, FleetCreateResult>
) {
  const qc = useQueryClient();
  const { onSuccess, ...rest } = options ?? {};
  return useMutation<FleetCreateResult, Error, FleetCreateInput>({
    mutationFn: (data) =>
      requestJson<FleetCreateResult>("/api/fleet", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
      }),
    onSuccess: (...args) => {
      qc.invalidateQueries({ queryKey: fleetKey });
      onSuccess?.(...args);
    },
    ...rest,
  });
}
