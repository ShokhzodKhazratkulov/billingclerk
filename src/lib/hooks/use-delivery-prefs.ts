"use client";

/**
 * Delivery preferences (Phase 1a-5 web-settings parity) — the three
 * AppConfig-backed toggles the Telegram bot's /settings command already
 * exposes (daily digest, invoice auto-email, statement auto-email), now also
 * readable/writable from the web Notifications settings tab.
 *
 * C-8: this file must stay a ZERO-server-import module. It talks ONLY to
 * /api/delivery-prefs over fetch — never import src/lib/delivery-prefs.ts or
 * src/lib/telegram/settings.ts here (those pull in db/with-org and will break
 * the client bundle with "Can't resolve 'dns'/'fs'").
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { requestJson } from "./request-json";

/** GET /api/delivery-prefs response (src/app/api/delivery-prefs/route.ts). */
export interface DeliveryPrefs {
  digest: boolean;
  invoiceEmail: boolean;
  statementEmail: boolean;
}

export type DeliveryPrefKey = keyof DeliveryPrefs;

export const deliveryPrefsKey = ["delivery-prefs"] as const;

export function useDeliveryPrefs() {
  return useQuery<DeliveryPrefs>({
    queryKey: deliveryPrefsKey,
    queryFn: () => requestJson<DeliveryPrefs>("/api/delivery-prefs"),
    staleTime: 60_000,
  });
}

/** PATCH /api/delivery-prefs { key, enabled } → the full fresh trio. The
 *  server re-reads after writing (never an optimistic echo), so onSuccess
 *  seeds the cache with that authoritative response — no useState(serverData)
 *  (C-4): every read of these toggles flows through the ["delivery-prefs"]
 *  query, and every write flows through this mutation. */
export function useUpdateDeliveryPref() {
  const qc = useQueryClient();
  return useMutation<DeliveryPrefs, Error, { key: DeliveryPrefKey; enabled: boolean }>({
    mutationFn: (body) =>
      requestJson<DeliveryPrefs>("/api/delivery-prefs", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
    onSuccess: (data) => {
      qc.setQueryData(deliveryPrefsKey, data);
      qc.invalidateQueries({ queryKey: deliveryPrefsKey });
    },
  });
}
