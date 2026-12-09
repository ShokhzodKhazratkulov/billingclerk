"use client";

/**
 * TanStack layer for the roadside register (SAF-5, ARCH-SPEC-tree2 §5.6).
 * Reads/writes go through /api/safety/roadside*; a component never calls
 * fetch. Every mutation invalidates, IN THIS ORDER: (1) the open drawer's
 * roadsideInspectionKey(id) when an id is bound, (2) roadsideKeyRoot — every
 * list variant, because the LIST carries the server-derived rollup columns
 * and a violation write must refresh the row the operator is looking at
 * (C-4). Nothing else: no driversKey/fleetKey — nothing on those surfaces
 * reads roadside data (§0.6), and an invalidation nobody consumes is noise a
 * test would then pin forever. roadside-invalidation.test.ts asserts the
 * ordered call list for all nine mutations.
 */
import { useMutation, useQuery, useQueryClient, type UseMutationOptions } from "@tanstack/react-query";
import { toast } from "@/components/kit/toast";
import { requestJson } from "./request-json";
import { validDateRange } from "@/lib/date-utils";
import type { RoadsideStatus, RoadsideUnitType } from "@/lib/roadside/vocabulary";
import type {
  RoadsideInspectionCreateInput,
  RoadsideInspectionUpdateInput,
  RoadsideViolationCreateInput,
  RoadsideViolationUpdateInput,
} from "@/lib/roadside/validation";

export interface RoadsideNamed { id: string; name: string }
export interface RoadsideUnit { id: string; unitNumber: string }

/** One register row — GET /api/safety/roadside items. */
export interface RoadsideInspectionRow {
  id: string;
  reportNumber: string;
  inspectionDate: string;
  inspectionTime: string | null;
  level: number;
  state: string | null;
  city: string | null;
  locationNote: string | null;
  driverId: string | null;
  coDriverId: string | null;
  truckId: string | null;
  trailerId: string | null;
  tripId: string | null;
  loadId: string | null;
  outOfService: boolean;
  totalFineCents: number;
  status: RoadsideStatus;
  correctedAt: string | null;
  certifiedByEmail: string | null;
  certificationNote: string | null;
  hasReport: boolean;
  reportFilename: string | null;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
  driver: RoadsideNamed | null;
  coDriver: RoadsideNamed | null;
  truck: RoadsideUnit | null;
  trailer: RoadsideUnit | null;
  _count: { violations: number };
}

/** Mutation routes return Prisma's scalar inspection row, not the joined list
 * projection. Reads are invalidated immediately, so consumers must not be
 * promised relations that are absent on the wire. */
export type RoadsideInspectionMutationRow = Omit<
  RoadsideInspectionRow,
  "driver" | "coDriver" | "truck" | "trailer" | "_count"
>;

export interface RoadsideViolationRow {
  id: string;
  inspectionId: string;
  section: string;
  code: string | null;
  description: string;
  outOfService: boolean;
  unitType: RoadsideUnitType;
  fineCents: number;
  correctedAt: string | null;
  correctionNote: string | null;
  createdAt: string;
}

/** GET /api/safety/roadside/[id] — the drawer. */
export interface RoadsideInspectionDetail {
  inspection: Omit<RoadsideInspectionRow, "_count"> & {
    trip: { id: string; tripNumber: string } | null;
    load: { id: string; loadNumber: string | null; customerName: string } | null;
  };
  violations: RoadsideViolationRow[];
}

export interface RoadsideListQueryInput {
  status?: RoadsideStatus;
  driverId?: string;
  truckId?: string;
  from?: string;
  to?: string;
  includeArchived?: boolean;
}

// --- query keys -------------------------------------------------------------
export const roadsideKeyRoot = ["roadside"] as const;
export const roadsideListKey = (q: RoadsideListQueryInput) => [...roadsideKeyRoot, "list", q] as const;
export const roadsideInspectionKey = (id: string) => [...roadsideKeyRoot, "inspection", id] as const;

function listHref(q: RoadsideListQueryInput): string {
  const params = new URLSearchParams();
  if (q.status) params.set("status", q.status);
  if (q.driverId) params.set("driverId", q.driverId);
  if (q.truckId) params.set("truckId", q.truckId);
  if (q.from) params.set("from", q.from);
  if (q.to) params.set("to", q.to);
  if (q.includeArchived) params.set("includeArchived", "1");
  params.set("take", "100");
  return `/api/safety/roadside?${params.toString()}`;
}

// --- reads ------------------------------------------------------------------
export function useRoadsideInspections(q: RoadsideListQueryInput) {
  return useQuery<{ items: RoadsideInspectionRow[]; nextCursor: string | null }>({
    queryKey: roadsideListKey(q),
    queryFn: () => requestJson(listHref(q)),
    enabled: validDateRange(q.from, q.to),
  });
}

export function useRoadsideInspection(id: string | null) {
  return useQuery<RoadsideInspectionDetail>({
    queryKey: roadsideInspectionKey(id ?? ""),
    queryFn: () => requestJson(`/api/safety/roadside/${encodeURIComponent(id!)}`),
    enabled: Boolean(id),
  });
}

export function roadsideReportDownloadUrl(id: string): string {
  return `/api/safety/roadside/${encodeURIComponent(id)}/report`;
}

// --- mutations ---------------------------------------------------------------
type MutationExtras<TVars, TData> = Omit<UseMutationOptions<TData, Error, TVars>, "mutationFn">;
type InspectionResponse = { inspection: RoadsideInspectionMutationRow };
type ViolationResponse = { violation: RoadsideViolationRow; inspection: RoadsideInspectionMutationRow };

const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

/** Shared wiring: the ordered invalidation every roadside mutation performs. */
function useRoadsideMutation<TVars, TData>(
  inspectionId: string | null,
  mutationFn: (vars: TVars) => Promise<TData>,
  options?: MutationExtras<TVars, TData>
) {
  const qc = useQueryClient();
  const { onSuccess, onError, ...rest } = options ?? {};
  return useMutation<TData, Error, TVars>({
    mutationFn,
    onSuccess: (...args) => {
      if (inspectionId) qc.invalidateQueries({ queryKey: roadsideInspectionKey(inspectionId) });
      qc.invalidateQueries({ queryKey: roadsideKeyRoot });
      onSuccess?.(...args);
    },
    onError: onError ?? ((e) => toast.error(e.message)),
    ...rest,
  });
}

export function useCreateInspection(options?: MutationExtras<RoadsideInspectionCreateInput, InspectionResponse>) {
  return useRoadsideMutation<RoadsideInspectionCreateInput, InspectionResponse>(
    null,
    (body) => requestJson("/api/safety/roadside", json("POST", body)),
    options
  );
}

export function useUpdateInspectionHeader(id: string, options?: MutationExtras<RoadsideInspectionUpdateInput, InspectionResponse>) {
  return useRoadsideMutation<RoadsideInspectionUpdateInput, InspectionResponse>(
    id,
    (body) => requestJson(`/api/safety/roadside/${encodeURIComponent(id)}`, json("PATCH", body)),
    options
  );
}

export function useAddViolation(id: string, options?: MutationExtras<RoadsideViolationCreateInput, ViolationResponse>) {
  return useRoadsideMutation<RoadsideViolationCreateInput, ViolationResponse>(
    id,
    (body) => requestJson(`/api/safety/roadside/${encodeURIComponent(id)}/violations`, json("POST", body)),
    options
  );
}

export function useUpdateViolation(
  id: string,
  options?: MutationExtras<{ violationId: string; patch: RoadsideViolationUpdateInput }, ViolationResponse>
) {
  return useRoadsideMutation<{ violationId: string; patch: RoadsideViolationUpdateInput }, ViolationResponse>(
    id,
    ({ violationId, patch }) =>
      requestJson(`/api/safety/roadside/${encodeURIComponent(id)}/violations/${encodeURIComponent(violationId)}`, json("PATCH", patch)),
    options
  );
}

export function useRemoveViolation(id: string, options?: MutationExtras<string, { success: boolean; inspection: RoadsideInspectionMutationRow }>) {
  return useRoadsideMutation<string, { success: boolean; inspection: RoadsideInspectionMutationRow }>(
    id,
    (violationId) =>
      requestJson(`/api/safety/roadside/${encodeURIComponent(id)}/violations/${encodeURIComponent(violationId)}`, { method: "DELETE" }),
    options
  );
}

export function useCertifyInspection(id: string, options?: MutationExtras<{ certificationNote?: string | null }, InspectionResponse>) {
  return useRoadsideMutation<{ certificationNote?: string | null }, InspectionResponse>(
    id,
    (body) => requestJson(`/api/safety/roadside/${encodeURIComponent(id)}/certify`, json("POST", body)),
    options
  );
}

export function useInspectionStatusAction(id: string, options?: MutationExtras<"close" | "reopen", InspectionResponse>) {
  return useRoadsideMutation<"close" | "reopen", InspectionResponse>(
    id,
    (action) => requestJson(`/api/safety/roadside/${encodeURIComponent(id)}/status`, json("POST", { action })),
    options
  );
}

/** PATCH {archived} — archive (true) or restore (false). admin only. */
export function useArchiveInspection(id: string, options?: MutationExtras<boolean, { success: boolean }>) {
  return useRoadsideMutation<boolean, { success: boolean }>(
    id,
    (archived) => requestJson(`/api/safety/roadside/${encodeURIComponent(id)}`, json("PATCH", { archived })),
    options
  );
}

export function useUploadInspectionReport(id: string, options?: MutationExtras<File, InspectionResponse>) {
  return useRoadsideMutation<File, InspectionResponse>(
    id,
    (file) => {
      const body = new FormData();
      body.append("file", file);
      return requestJson(`/api/safety/roadside/${encodeURIComponent(id)}/report`, { method: "POST", body });
    },
    options
  );
}
