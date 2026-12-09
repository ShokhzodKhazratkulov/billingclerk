/**
 * v1.2 local parse verification — PURE token matching (no I/O, exhaustively tested).
 *
 * The question this module answers: does the amount / VIN that the parser CLAIMED it
 * extracted literally appear in the document's OWN extracted characters? This is a
 * zero-cost, in-process sanity check run at ingest, NOT a re-parse: the AI model stays the
 * parser; this only asks "is the number you reported actually printed on the paper?"
 *
 * TRI-STATE by construction (locked under-flag discipline, mirrors verify-agent's
 * "when in doubt, no card"):
 *   true  → the claim's text form is present in the readable text
 *   false → ONLY when we searched readable text and it is genuinely ABSENT
 *   null  → we could NOT judge (text too thin to trust — an empty/near-empty OCR or
 *           PDF-text layer). null is NEVER a failure; the caller treats it as "unknown".
 *
 * MONEY (C-5): grossVariants takes integer CENTS (money.ts's unit) and only DIFFS/
 * FORMATS them — it never re-implements money rounding. It builds the STRING forms a
 * human document might print for that exact amount; the compare is pure string search.
 */

/**
 * Below this many extracted characters, the text layer is too thin to trust a
 * "not found" as a real absence (a blank OCR, a scanned-PDF empty text layer, a
 * one-line stub). At/under this, findGross/findVin return null ("could not judge"),
 * never false. ~40 chars ≈ a couple of short lines — enough to expect a rate/VIN to
 * co-occur if the document truly carries one.
 */
export const MIN_JUDGEABLE_CHARS = 40;

/**
 * The string forms a document might print for an amount given as integer CENTS.
 * Built for the EXACT amount (no rounding — cents are already the money.ts unit):
 *   6000  ($60.00)   → "60", "60.00", "$60", "$60.00", "$ 60", "$ 60.00"
 *   120000 ($1,200)  → adds thousands-separated "1,200" / "1,200.00" AND the
 *                       un-separated "1200" / "1200.00" AND the space-separated
 *                       "1 200" / "1 200.00" (OCR'd PDF text layers and non-US
 *                       broker templates print thousands with a space — F4).
 * Whole-dollar amounts (cents % 100 === 0) also emit no-decimal forms, but ONLY the
 * CURRENCY-PREFIXED ones ("$600", "$ 600") — never the bare "600" (F1). A bare
 * unsigned dollar run with no ".00" tail is indistinguishable from a mileage/weight/
 * PO/zip number ("600 miles", "26000 lbs"), so confirming on it false-confirms a
 * MISPARSED gross exactly when verification should catch it; correctness outranks the
 * lost recall of a round rate printed as a bare integer. A non-whole amount ($60.50)
 * likewise emits only the 2-decimal forms.
 *
 * NOTE ON BOUNDARIES (F1): every variant is additionally matched at a VALUE boundary
 * (see boundaryMatch) so a "$1,200.00" can't confirm inside "$11,200.00" and a "600.00"
 * can't confirm inside "3600.00".
 *
 * Returns a de-duplicated set of candidate substrings; findGross tests each against
 * the haystack. Negative/zero/NaN cents → empty set (nothing to look for — the caller
 * already treats a null/absent gross as "unknown", never searches for $0).
 */
export function grossVariants(cents: number): string[] {
  if (!Number.isFinite(cents) || cents <= 0) return [];
  const whole = Math.floor(cents / 100);
  const rem = cents % 100;
  const isWhole = rem === 0;

  // The dollar integer part, with and without thousands separators (comma AND space —
  // "1,200", "1 200", and the un-separated "1200"; documents print all three).
  const plain = String(whole); // "1200"
  const grouped = whole.toLocaleString("en-US"); // "1,200" (no-op under 1000)
  const dollarForms = new Set<string>([plain]);
  if (grouped !== plain) {
    dollarForms.add(grouped); // "1,200"
    dollarForms.add(grouped.replace(/,/g, " ")); // "1 200" (space-separated thousands, F4)
  }

  const centsStr = String(rem).padStart(2, "0"); // "00".."99"

  // Two-decimal forms are safe to emit UNSIGNED (the ".00" tail is itself a strong
  // dollar signal). The bare no-decimal form is currency-SIGN-only (see below).
  const decimalForms = new Set<string>();
  for (const d of dollarForms) decimalForms.add(`${d}.${centsStr}`); // "1,200.00"

  const out = new Set<string>();
  for (const n of decimalForms) {
    out.add(n); // "1,200.00"
    out.add(`$${n}`); // "$1,200.00"
    out.add(`$ ${n}`); // "$ 1,200.00"
  }
  // Whole dollars also print without decimals — but ONLY behind a currency sign, so a
  // bare unsigned "600" can never false-confirm a mileage/weight/PO run (F1).
  if (isWhole) {
    for (const d of dollarForms) {
      out.add(`$${d}`); // "$600" / "$1,200" / "$1 200"
      out.add(`$ ${d}`); // "$ 600" / "$ 1,200" / "$ 1 200"
    }
  }
  return [...out];
}

/** Escape a string for literal use inside a RegExp. */
function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Does `variant` appear in `haystack` at a NUMERIC VALUE boundary (F1)? A raw
 * `includes()` false-confirms a bare dollar run ("600") against the digits of an
 * UNRELATED number — "600 miles", "26000 lbs", a PO/load#, a zip. We require that the
 * character immediately BEFORE the match is not a digit/decimal-point, and the char
 * immediately AFTER is not a digit/decimal-point, so "600" matches "$600 all-in" and
 * "rate 600 usd" but NOT the "600" inside "26000", "600.50", or "1600". The currency
 * sign / comma / space that are PART of a variant sit inside the match, so the lookaround
 * only excludes DIGIT-run continuation, never a legitimate value edge.
 */
function boundaryMatch(haystack: string, variant: string): boolean {
  const re = new RegExp(`(?<![\\d.])${escapeRegExp(variant)}(?![\\d.])`);
  return re.test(haystack);
}

/**
 * Does the document text contain ANY printed form of `cents`?
 *   - text under MIN_JUDGEABLE_CHARS (after trim) → null (can't judge)
 *   - cents non-positive / non-finite            → null (nothing to look for; the
 *       caller passes null for an absent gross, so this path is defensive only)
 *   - a variant matches at a value boundary       → true
 *   - the EXACT form is absent but a same-dollars amount with a DIFFERENT decimal
 *     tail is printed (a rounding/format mismatch, F2) → null (can't judge — do NOT
 *     emit a wrong "absent" card for a gross that may well be correct)
 *   - searched readable text, genuinely absent    → false
 * Digits need no case-folding; each variant is matched at a value boundary (see
 * boundaryMatch) so a "$1,200.00" on the page matches the "$1,200.00" variant but a
 * bare-dollar variant can't false-confirm inside an unrelated digit run.
 */
export function findGross(text: string, cents: number | null): boolean | null {
  if (typeof text !== "string") return null;
  const trimmed = text.trim();
  if (trimmed.length < MIN_JUDGEABLE_CHARS) return null;
  if (cents == null || !Number.isFinite(cents) || cents <= 0) return null;
  const variants = grossVariants(cents);
  if (variants.length === 0) return null;
  for (const v of variants) {
    if (boundaryMatch(trimmed, v)) return true;
  }
  // F2 — rounding/format ambiguity: grossVariants only ever prints the 2-decimal form
  // of `cents` (money.ts rounds a 1- or 3+-decimal rate into cents), so a document that
  // literally prints "1250.5" or "1250.505" for a CORRECTLY-parsed gross would find no
  // exact variant and be wrongly flagged "absent". If the SAME dollar integer appears
  // followed by a decimal point and a differing fraction, the gross is plausibly right
  // and merely reprinted — return null (unknown), never a wrong "absent" card. Under
  // the locked under-flag discipline, silence beats a false card.
  const whole = Math.floor(cents / 100);
  const dollarForms = new Set<string>([String(whole)]);
  const grouped = whole.toLocaleString("en-US");
  if (grouped !== String(whole)) {
    dollarForms.add(grouped);
    dollarForms.add(grouped.replace(/,/g, " "));
  }
  for (const d of dollarForms) {
    // e.g. "1250." — the dollars, at a value boundary, immediately followed by a
    // decimal point (a differently-rounded/printed fraction we can't reconstruct).
    if (new RegExp(`(?<![\\d.])${escapeRegExp(d)}\\.\\d`).test(trimmed)) return null;
  }
  return false;
}

/**
 * Normalize a run of text for VIN scanning: uppercase + strip EVERY space and dash,
 * so a VIN printed as "1HGCM 8263 3A-004352" (OCR line-wrap / grouping) still matches
 * the contiguous 17-char claim. We normalize the HAYSTACK (a full copy) — not just the
 * needle — because the separators land INSIDE the printed VIN, not around it.
 */
function normalizeForVinScan(s: string): string {
  return s.toUpperCase().replace(/[\s-]/g, "");
}

/**
 * Does the document text contain the claimed VIN?
 *   - text under MIN_JUDGEABLE_CHARS (after trim) → null (can't judge)
 *   - vin not a clean 17-char claim              → null (a partial/garbage claim is
 *       not judgeable — mirrors verify-agent normalizeVin's 17-exact discipline)
 *   - the normalized VIN appears in the normalized haystack → true
 *   - searched, absent                            → false
 * Case-insensitive; tolerates spaces/dashes INSIDE the printed VIN by scanning a
 * normalized copy of the whole text (see normalizeForVinScan).
 */
export function countVinOccurrences(text: string, vin: string | null): number | null {
  if (typeof text !== "string") return null;
  const trimmed = text.trim();
  if (trimmed.length < MIN_JUDGEABLE_CHARS) return null;
  if (typeof vin !== "string") return null;
  const needle = normalizeForVinScan(vin);
  // A VIN is spec'd to be EXACTLY 17 chars; anything else is a partial/garbage claim
  // we can't judge (never false — under-flag). Same 17-exact rule the verify agent uses.
  if (needle.length !== 17) return null;
  const haystack = normalizeForVinScan(trimmed);
  let count = 0;
  let cursor = 0;
  while (cursor <= haystack.length - needle.length) {
    const found = haystack.indexOf(needle, cursor);
    if (found < 0) break;
    count += 1;
    cursor = found + needle.length;
  }
  return count;
}

export function findVin(text: string, vin: string | null): boolean | null {
  const count = countVinOccurrences(text, vin);
  return count == null ? null : count > 0;
}
