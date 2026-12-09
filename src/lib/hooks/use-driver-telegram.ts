"use client";

/**
 * TanStack Query data layer for a driver's Telegram connection status
 * (Drivers page S5 addition). Talks to /api/drivers/invite — same shape as
 * use-deductions.ts: every read/write routes through `requestJson` (res.ok →
 * thrown Error, so onError always fires), and every mutation invalidates the
 * driver's own ["driver-telegram", driverId] key on success (C-4 — a mint/
 * disconnect changes the status this hook reads).
 *
 * The invite POST's `url` is the t.me deep link the owner texts the driver
 * once — it is NOT persisted anywhere client-side beyond the mutation's own
 * result (same one-time-exposure posture as the inspection link mint used to
 * have): the caller copies it to the clipboard / shows it in a readonly input
 * immediately, then it's gone until the next mint (which rotates it, per the
 * route's semantics).
 */
import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationOptions,
} from "@tanstack/react-query";
import { toast } from "@/components/kit/toast";
import { requestJson } from "./request-json";

// ---------------------------------------------------------------------------
// Query keys
// ---------------------------------------------------------------------------

export const driverTelegramKey = (driverId: string) => ["driver-telegram", driverId] as const;

// ---------------------------------------------------------------------------
// Read shape — GET /api/drivers/invite?driverId=
// ---------------------------------------------------------------------------

export type DriverTelegramStatus = "connected" | "invited" | "none";

export interface DriverTelegramStatusResult {
  status: DriverTelegramStatus;
  /** Only present when status === "connected" — the linked TelegramUser's label. */
  telegramLabel?: string;
}

/** useDriverTelegramStatus(driverId) — the driver's Telegram connection state:
 *  "connected" (a TelegramUser links this driver), "invited" (an open,
 *  unaccepted invite is outstanding), or "none". */
export function useDriverTelegramStatus(
  driverId: string | null | undefined,
  options?: { enabled?: boolean }
) {
  return useQuery<DriverTelegramStatusResult>({
    queryKey: driverTelegramKey(driverId ?? ""),
    queryFn: () =>
      requestJson<DriverTelegramStatusResult>(
        `/api/drivers/invite?driverId=${encodeURIComponent(driverId ?? "")}`
      ),
    enabled: (options?.enabled ?? true) && !!driverId,
  });
}

// ---------------------------------------------------------------------------
// Mutations
// ---------------------------------------------------------------------------

type MutationExtras<TVars, TData> = Omit<UseMutationOptions<TData, Error, TVars>, "mutationFn">;

function useInvalidatingMutation<TVars, TData>(
  driverId: string,
  mutationFn: (vars: TVars) => Promise<TData>,
  options?: MutationExtras<TVars, TData>
) {
  const qc = useQueryClient();
  const { onSuccess, onError, ...rest } = options ?? {};
  return useMutation<TData, Error, TVars>({
    mutationFn,
    onSuccess: (...args) => {
      qc.invalidateQueries({ queryKey: driverTelegramKey(driverId) });
      onSuccess?.(...args);
    },
    onError: onError ?? ((e) => toast.error(e.message)),
    ...rest,
  });
}

export interface InviteDriverResult {
  url: string;
}

/** useInviteDriver(driverId) — POST /api/drivers/invite {driverId}. Mints (or
 *  rotates, if one is already outstanding) a single-use invite deep link. */
export function useInviteDriver(
  driverId: string,
  options?: MutationExtras<void, InviteDriverResult>
) {
  return useInvalidatingMutation<void, InviteDriverResult>(
    driverId,
    () =>
      requestJson<InviteDriverResult>("/api/drivers/invite", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ driverId }),
      }),
    options
  );
}

export interface DisconnectDriverResult {
  success: boolean;
  unlinked: number;
}

/** useDisconnectDriver(driverId) — DELETE /api/drivers/invite?driverId=.
 *  Unlinks the Telegram account and expires any open invite. */
export function useDisconnectDriver(
  driverId: string,
  options?: MutationExtras<void, DisconnectDriverResult>
) {
  return useInvalidatingMutation<void, DisconnectDriverResult>(
    driverId,
    () =>
      requestJson<DisconnectDriverResult>(
        `/api/drivers/invite?driverId=${encodeURIComponent(driverId)}`,
        { method: "DELETE" }
      ),
    options
  );
}
