"use client";

/**
 * TanStack Query mutation layer for drivers — the write-side companion to
 * `useDrivers()` (use-loads.ts). Replaces drivers-section.tsx's hand-rolled
 * fetch handlers, which never checked res.ok: a rejected add/edit (validation
 * 400, RLS deny, network drop) silently reverted on the next refetch with no
 * message, and the section kept its own useState driver cache that never
 * synced with the shared ['drivers'] query every other screen reads.
 *
 * Every mutation invalidates drivers, loads, and the compliance aggregate on
 * success. Loads embed the linked driver's effective rig, so an equipment edit
 * must refresh dispatch too (C-4 cache coherence).
 * Errors surface via toast.error by default; callers can layer their own
 * onSuccess/onError without losing either behavior.
 *
 * Money note (AGENTS.md): `marginPercent` is the company's cut percentage
 * (0–100), NOT money — no cents conversion belongs in this layer.
 */
import {
  useMutation,
  useQueryClient,
  type UseMutationOptions,
} from "@tanstack/react-query";
import { toast } from "@/components/kit/toast";
import { requestJson } from "./request-json";
import { driversKey, loadsKey, type Driver } from "./use-loads";
import { complianceExpiringKeyRoot } from "./use-compliance";

/** POST /api/drivers body (driverCreateSchema). Equipment is linked by asset id. */
export interface CreateDriverInput {
  name: string;
  phone?: string | null;
  email?: string | null;
  licenseNumber?: string | null;
  truckId?: string | null;
  trailerId?: string | null;
  type?: string | null;
  marginPercent?: number;
  weeklyCarCapacity?: number | string | null;
  status?: string | null;
  address?: string | null;
  notes?: string | null;
  hireDate?: string | null;
  operableOnly?: boolean;
  /** Wave D ACC-9′: default chargeback flag for new fuel purchases naming this driver. */
  fuelChargebackDefault?: boolean;
}

/** PUT /api/drivers body (driverUpdateSchema): id + a partial patch. */
export interface UpdateDriverInput extends Partial<CreateDriverInput> {
  id: string;
}

type MutationExtras<TVars, TData> = Omit<
  UseMutationOptions<TData, Error, TVars>,
  "mutationFn"
>;

/** Shared onSuccess/onError wiring for roster, onboarding, and compliance. */
function useDriverMutation<TVars, TData = Driver>(
  mutationFn: (vars: TVars) => Promise<TData>,
  options?: MutationExtras<TVars, TData>
) {
  const qc = useQueryClient();
  const { onSuccess, onError, ...rest } = options ?? {};
  return useMutation<TData, Error, TVars>({
    mutationFn,
    onSuccess: (...args) => {
      qc.invalidateQueries({ queryKey: driversKey });
      qc.invalidateQueries({ queryKey: loadsKey });
      // Adding the first driver ticks the onboarding checklist; a delete can
      // untick it. Literal key avoids a use-drivers↔use-onboarding import cycle.
      qc.invalidateQueries({ queryKey: ["onboarding"] });
      qc.invalidateQueries({ queryKey: complianceExpiringKeyRoot });
      onSuccess?.(...args);
    },
    onError: onError ?? ((e) => toast.error(e.message)),
    ...rest,
  });
}

/** useCreateDriver — POST /api/drivers. */
export function useCreateDriver(options?: MutationExtras<CreateDriverInput, Driver>) {
  return useDriverMutation<CreateDriverInput>(
    (data) =>
      requestJson<Driver>("/api/drivers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
      }),
    options
  );
}

/** useUpdateDriver — PUT /api/drivers with { id, ...patch }. */
export function useUpdateDriver(options?: MutationExtras<UpdateDriverInput, Driver>) {
  return useDriverMutation<UpdateDriverInput>(
    (data) =>
      requestJson<Driver>("/api/drivers", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
      }),
    options
  );
}

/**
 * useDeleteDriver — DELETE /api/drivers?id=<id>. The route 409s (P2003
 * RESTRICT) when the driver has load/settlement history; that message surfaces
 * via the default error toast. The confirm() guard stays at the CALL SITE.
 */
export function useDeleteDriver(
  options?: MutationExtras<string, { success: boolean }>
) {
  return useDriverMutation<string, { success: boolean }>(
    (id) =>
      requestJson<{ success: boolean }>(
        `/api/drivers?id=${encodeURIComponent(id)}`,
        { method: "DELETE" }
      ),
    options
  );
}
