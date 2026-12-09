"use client";

/**
 * Phase D — TanStack layer for the driver *profile* surface (drivers-section's
 * rail + detail view). Deliberately a SEPARATE file from use-drivers.ts /
 * use-loads.ts (owned by the API-side agent): those model the roster's shared
 * ['drivers'] list + margin/status CRUD. Here we model the richer per-driver
 * reads the profile card needs (full profile, activity).
 *
 * The document CRUD that used to live here (DRIVER_DOCUMENT_TYPES,
 * DriverDocument, useDriverDocuments, the upload/create/update/delete
 * mutations) is RETIRED (F-2) — src/lib/hooks/use-compliance-docs.ts is the
 * replacement, reading/writing ComplianceDoc/ComplianceDocVersion instead of
 * the DriverDocument routes, which were removed in PR #430. The
 * DriverDocument TABLE follows the release-1/2 contract separately: client
 * stopped selecting it in release 1 (PR #435), dropped in release 2, migration
 * 20260829160000.
 *
 * Every fetch goes through requestJson (res.ok enforced → non-2xx becomes a
 * rejected promise carrying the server's { error }), so useQuery error state
 * and useMutation.onError always fire. No money is touched here; marginPercent
 * is the company's cut % (0–100), surfaced DISPLAY-only as "Keeps N%".
 *
 * API contract (implemented by the API agent, verified against the routes):
 *   GET  /api/drivers                              → Driver[] (FULL rows incl.
 *        the Phase D profile fields — findMany with no select). The profile
 *        card reads its driver from this shared ['drivers'] list, so there is
 *        NO per-id profile fetch and no duplicate cache.
 *   GET  /api/drivers/activity?driverId=:id        → ActivityEvent[]
 */
import { useQuery } from "@tanstack/react-query";
import { requestJson } from "./request-json";
import { useDrivers, type Driver } from "./use-loads";

/**
 * The full driver row including the Phase D profile fields the roster list type
 * (use-loads' Driver) omits. GET /api/drivers returns these on every row, so we
 * widen the shared list row here rather than fetch a per-id endpoint. Date
 * fields arrive as ISO strings over JSON; date-utils formatDateUTC /
 * daysUntilDue tolerate either an ISO instant or a "YYYY-MM-DD" day-string.
 *
 * licenseExpiration is NOT here (F-2; the client stopped selecting the
 * column in release 1, PR #435; the column itself was dropped in release 2,
 * migration 20260829160000): the CDL expiry now comes from the driver's
 * ComplianceDoc('Driver','CDL') current version via useComplianceDocs,
 * passed into driver-profile-details.tsx as cdlExpiresOn.
 */
export interface DriverProfile extends Driver {
  address: string | null;
  hireDate: string | null;
  notes: string | null;
  trailerType: string | null;
  operableOnly: boolean;
  unitCount: number | null;
}

/** One activity event derived from a driver's loads (server shape from
 *  lib/driver-activity buildDriverActivity). loadNumber is plain text for now —
 *  entity URLs are P5's job. `location` is origin for a pickup, destination for
 *  a delivery; `date` is the event instant; `dayKey` the pre-formatted UTC day
 *  label the server groups on. */
export interface DriverActivityEvent {
  kind: "picked_up" | "delivered";
  confirmed: boolean;
  loadId: string;
  loadNumber: string | null;
  location: string;
  date: string;
  dayKey: string;
}

// --- query keys -------------------------------------------------------------
export const driverActivityKey = (id: string) =>
  ["driver-activity", id] as const;

// --- reads ------------------------------------------------------------------

/**
 * The selected driver's full profile row, READ from the shared ['drivers'] list
 * (GET /api/drivers returns full rows — no per-id endpoint). Returns a shape
 * mirroring useQuery's used fields so the card's loading/error handling is
 * unchanged, but there's no second network request or cache. The list row is
 * widened to DriverProfile: the API sends the Phase D fields on every row, the
 * base Driver type just doesn't name them yet (owned by the API agent).
 */
export function useDriverProfile(id: string | null): {
  data: DriverProfile | undefined;
  isLoading: boolean;
  error: Error | null;
  refetch: () => void;
} {
  const { data, isLoading, error, refetch } = useDrivers();
  const driver = id
    ? (data?.find((d) => d.id === id) as DriverProfile | undefined)
    : undefined;
  return { data: driver, isLoading, error, refetch };
}

export function useDriverActivity(id: string | null) {
  return useQuery<DriverActivityEvent[]>({
    queryKey: driverActivityKey(id ?? ""),
    queryFn: () =>
      requestJson<DriverActivityEvent[]>(
        `/api/drivers/activity?driverId=${encodeURIComponent(id!)}`
      ),
    enabled: Boolean(id),
  });
}
