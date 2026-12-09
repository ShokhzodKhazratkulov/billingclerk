/**
 * Display-edge formatting for the forms tier (Phase 3). This module turns what a
 * human types into a clean display string; it is deliberately NOT a money
 * authority. Integer-cents math and rounding live in money.ts and only there —
 * these helpers hand off a normalized dollar STRING that money.ts's toCents can
 * consume unchanged. A bug here can misformat a field; it can never change what
 * amount gets stored (that path still runs the typed string through toCents at
 * the API boundary).
 */

import { normalizeDollarInput, toCents, toCSVDecimal } from "@/lib/money";

/** Raw VIN evidence may include formatting/OCR noise; the wire preserves up to
 *  40 characters while canonical matching still requires exactly 17. */
export const VIN_MAXLENGTH = 40;
const VIN_COMPLETE = /^[A-HJ-NPR-Z0-9]{17}$/i;

/**
 * Paste-tolerant VIN entry normalization. PDF text commonly inserts spaces,
 * zero-width characters, hyphens, or a stray dot inside an otherwise exact VIN.
 * Strip only those known separators when the result is 1–17 alphanumeric
 * characters; leave other OCR text intact for explicit review instead of
 * manufacturing a canonical identity.
 */
export function normalizeVinInput(raw: string): string {
  const trimmed = raw.normalize("NFKC").trim();
  const withoutFormatting = trimmed.replace(/[\s.\-\u200B-\u200D\u2060\uFEFF]+/g, "");
  if (/^[A-Za-z0-9]{1,17}$/.test(withoutFormatting)) {
    return withoutFormatting.toUpperCase();
  }
  return trimmed;
}

/**
 * Normalize a typed money string to a plain dollar string with exactly two
 * decimals — or "" for an empty/garbage field. Empty must stay empty (never
 * "0.00"): a blank the user never touched is not a zero-dollar load. Delegate
 * rounding to money.ts, exactly as collection fields and the API do. Truncating
 * here would change the amount before it reaches that shared authority.
 */
export function parseMoneyInput(raw: string): string {
    const cleaned = normalizeDollarInput(raw);
    if (cleaned == null || cleaned === "" || !Number.isFinite(Number(cleaned))) return "";
    const cents = toCents(cleaned);
    return Number.isSafeInteger(cents) ? toCSVDecimal(cents) : "";
}

/**
 * Blur formatter for a money input: the normalized value WITH the $ and
 * thousands grouping, ready to drop straight back into the text input's value.
 * Empty in → empty out (no "$0.00" on an untouched field). Delegates the actual
 * currency rendering to en-US grouping so it matches formatUSD's look without
 * importing cents (this layer speaks dollar-strings, money.ts speaks cents).
 */
export function formatMoneyOnBlur(raw: string): string {
    const normalized = parseMoneyInput(raw);
    if (normalized === "") return "";
    const n = Number(normalized);
    return n.toLocaleString("en-US", { style: "currency", currency: "USD" });
}

/**
 * Progressive US-phone mask. Tolerant of paste (strips any non-digits first, so
 * "+1 555…", "555.123.4567", and a bare 10-digit string all normalize) and caps
 * at 10 digits. Formats incrementally so the mask grows as the user types
 * rather than only snapping into shape when complete.
 */
export function maskPhoneInput(raw: string): string {
    let all = raw.replace(/\D/g, "");
    // Pasted "+1 555…" arrives as 11 digits leading with the US country code —
    // drop it so the mask reads the 10-digit national number, not "1555…".
    if (all.length === 11 && all.startsWith("1")) all = all.slice(1);
    const digits = all.slice(0, 10);
    if (digits.length === 0) return "";
    if (digits.length < 4) return `(${digits}`;
    if (digits.length < 7) return `(${digits.slice(0, 3)}) ${digits.slice(3)}`;
    return `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`;
}

/** True only when a VIN is a complete, spec-valid 17-char code. Blank reads as
 *  incomplete (not invalid) — VIN is optional, so an empty field is allowed by
 *  the schema; this just gates the "looks done" affordance. */
export function isCompleteVin(vin: string): boolean {
    return VIN_COMPLETE.test(vin);
}
