/**
 * Dispatch board's last-used view mode (Table / Board / Week) — persisted so a
 * dispatcher who always works Week doesn't land on a different layout every
 * time they open /dispatch. Precedence (see dispatch-board.tsx): URL `?mode=`
 * param > this stored value > "week" (the owner-directed hard default).
 *
 * Stored in localStorage via createStoredEnumPref (shared with
 * billing-tab-pref.ts): client-only, a corrupt or absent value degrades to the
 * caller's fallback, never an error — this is a UI convenience, not data.
 */
import { createStoredEnumPref } from "@/lib/stored-pref";

export type DispatchMode = "table" | "board" | "week";
const VALID_MODES: readonly DispatchMode[] = ["table", "board", "week"];

const pref = createStoredEnumPref<DispatchMode>("bc.dispatch.mode", VALID_MODES);

/** Read the last-used mode. Returns null on any missing/garbage value (never
 *  throws) — the caller decides the fallback (SSR calls this with no window,
 *  so it must also return null there, not guess a default). */
export function getStoredDispatchMode(): DispatchMode | null {
  return pref.get();
}

/** Persist the mode. Best-effort: a write failure (private mode, quota) is
 *  swallowed — the preference is optional, not a guarantee. */
export function setStoredDispatchMode(mode: DispatchMode): void {
  pref.set(mode);
}
