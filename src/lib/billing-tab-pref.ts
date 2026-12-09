/**
 * Billing page's last-used tab (Billing / Payments) — persisted so a billing
 * user who lives in Payments doesn't land back on the Billing table every time
 * they navigate away and return. Precedence (see billing-view.tsx):
 * URL `?tab=` param > this stored value > "billing" (the hard default).
 *
 * "customers" (Customers / AR) was removed as a NAV tab (WS-2, 2026-07-20) —
 * CustomersSection/the AR data/route are all still intact, just not reachable
 * from this tab rail. `enumCodec`/`createStoredEnumPref` both reject any value
 * outside BILLING_TABS, so a persisted `bc.billing.tab="customers"` or a stale
 * `?tab=customers` deep link decodes to null and the caller's "billing" default
 * applies — no crash, no blank panel. Reversible in one line: re-add
 * "customers" to BILLING_TABS and its TabsContent in billing-view.tsx.
 *
 * Same contract as dispatch-mode-pref.ts via createStoredEnumPref: client-only,
 * corrupt/absent values degrade to the caller's fallback, never an error.
 */
import { createStoredEnumPref } from "@/lib/stored-pref";

export type BillingTab = "billing" | "payments";
export const BILLING_TABS: readonly BillingTab[] = ["billing", "payments"];

const pref = createStoredEnumPref<BillingTab>("bc.billing.tab", BILLING_TABS);

/** Read the last-used tab. Null on missing/garbage/no-window — caller decides
 *  the fallback (SSR must also get null, not a guessed default). */
export function getStoredBillingTab(): BillingTab | null {
  return pref.get();
}

/** Persist the tab. Best-effort — a write failure is swallowed. */
export function setStoredBillingTab(tab: BillingTab): void {
  pref.set(tab);
}
