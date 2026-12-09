/**
 * Dollars-as-typed -> integer cents, at the form's SUBMIT EDGE only. The wire
 * never carries a dollar string (roadside/validation.ts takes
 * `fineCents: z.number().int()`); this is the one place a human's "$500.00"
 * becomes 50000, and it REFUSES instead of guessing (C-5):
 *
 *   ""  / "   "  -> { ok: false, reason: "empty" }      never 0
 *   "500,00"     -> { ok: false, reason: "unreadable" } locale comma: the
 *                   thousands-group regex in normalizeDollarInput admits only
 *                   `\d{1,3}(,\d{3})+`, so this is rejected, not read as 500
 *   "abc" / "$"  -> { ok: false, reason: "unreadable" }
 *   "$500.00"    -> { ok: true, cents: 50000 }
 *   "1,200.5"    -> { ok: true, cents: 120050 }
 *   "0"          -> { ok: true, cents: 0 }               a $0 fine is legal
 *   > $1,000,000 -> { ok: false, reason: "too-large" }   mirrors MAX_FINE_CENTS
 *   "1.005"      -> { ok: false, reason: "unreadable" } no fractional-cent
 *   400 digits    -> { ok: false, reason: "too-large" }  never Infinity -> $0
 *
 * Why not toCents/toCentsStrict directly (ARCH-SPEC §0.12): toCents returns 0
 * for garbage (the `|| 0` shape C-5 bans); toCentsStrict returns 0 for "" and
 * throws on a present 0 — right for a rate con, wrong for a fine.
 * toCents is called ONLY after the canonical output is finite, within the
 * product cap, and carries at most two non-zero fractional digits. That keeps
 * the conversion policy in money.ts without letting binary rounding or its
 * non-finite fallback turn a present amount into a different fine.
 *
 * ZERO-SERVER-IMPORT: money.ts imports nothing.
 */
import { normalizeDollarInput, toCents, toDollars } from "@/lib/money";
import { MAX_FINE_CENTS } from "./vocabulary";

export type FineInputResult =
  | { ok: true; cents: number }
  | { ok: false; reason: "empty" | "unreadable" | "too-large" };

export function fineInputToCents(raw: string | null | undefined): FineInputResult {
  const normalized = normalizeDollarInput(raw ?? "");
  if (normalized === null) return { ok: false, reason: "unreadable" };
  if (normalized === "") return { ok: false, reason: "empty" };
  const dollars = Number(normalized);
  if (!Number.isFinite(dollars) || dollars > toDollars(MAX_FINE_CENTS)) {
    return { ok: false, reason: "too-large" };
  }
  const fractionalDigits = (normalized.split(".")[1] ?? "").replace(/0+$/, "");
  if (fractionalDigits.length > 2) return { ok: false, reason: "unreadable" };
  const cents = toCents(normalized);
  if (!Number.isInteger(cents) || cents < 0) return { ok: false, reason: "unreadable" };
  if (cents > MAX_FINE_CENTS) return { ok: false, reason: "too-large" };
  return { ok: true, cents };
}
