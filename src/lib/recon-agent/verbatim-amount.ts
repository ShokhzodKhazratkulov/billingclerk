/**
 * Reconciliation agent (REC-1) — VALUE-LEVEL amount grounding. A PURE module (no db/
 * fetch/LLM). The recon roadmap's PR-3 finding: ~68% of financial-extraction errors are
 * numeric HALLUCINATIONS — a plausible fabricated amount that no confidence score catches
 * (the model is confident about a number it invented). The only defense that catches a
 * fabricated number is GROUNDING it: does the amount the extractor claims actually appear,
 * literally, in the source text? If it does not, the row is UNVERIFIED and must never book.
 *
 * `amountAppearsVerbatim(amountCents, rawText)` is that grounding check. It is TRUE iff the
 * amount appears in the text in ANY conventional US money rendering:
 *   - "$1,234.56"      ($, thousands separators, cents)
 *   - "1,234.56"       (thousands separators, cents, no $)
 *   - "$1234.56"       ($, no separators, cents)
 *   - "1234.56"        (no separators, cents)
 *   - "$ 1,234.56"     (a SPACE after the $ — some HTML/PDF pastes do this)
 * and, when the amount is a WHOLE number of dollars (cents % 100 === 0), the integer-dollar
 * forms too ("$1,234", "1234", "$ 1,234"). Case of the surrounding text is irrelevant (money
 * has no letters, but the caller passes mixed-case blobs; we don't lowercase — digits are
 * digits). WORD-BOUNDARY guarded so a shorter amount never matches inside a longer digit run:
 * "440.00" must NOT match inside "1,440.00", and "1234" must NOT match inside "123456".
 *
 * NEGATIVE amounts are OUT OF SCOPE (verified in adapters/types.ts): every adapter parses its
 * amount via parseAmountAtBoundary → toCentsStrict, which THROWS on any non-positive value
 * (`cents <= 0`), so an EvidenceDraft.amountCents is either null or a POSITIVE integer-cents
 * value. The caller only runs this guard on amountCents != null. We therefore treat a
 * non-positive / non-integer / non-finite input as "cannot be verified" → false (never crash).
 *
 * MONEY (C-5): the candidate strings are derived from integer cents by INTEGER division —
 * NO float math (no `cents/100`), so a large value like 123456789 cents renders as exactly
 * "$1,234,567.89" with no binary-float drift.
 */

/** Escape the regex metacharacters in a literal money rendering ("$", ".", ","). */
function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Group the integer part of a dollar amount with commas WITHOUT float math or locale
 * formatting: "1234567" → "1,234,567". Pure string work on the digit run.
 */
function withThousands(intDigits: string): string {
  return intDigits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/**
 * The exact-money candidate renderings for an integer-cents amount, derived by INTEGER
 * division (never `cents/100`) so no float drift can occur. Returns the distinct literal
 * strings that, if any appears verbatim in the text (boundary-guarded), verify the amount.
 *
 * For a whole-dollar amount (cents % 100 === 0) we ALSO emit the integer-dollar forms
 * ("$1,234" / "1234"), since a voucher may render "$440" for a $440.00 line. For a
 * fractional amount we emit ONLY the cents forms (an extractor claiming $440.56 is NOT
 * verified by a bare "440" in the text).
 */
export function verbatimCandidates(amountCents: number): string[] {
  // Defensive (the caller already gates on a positive integer): a non-positive / non-integer
  // / non-finite value can never be "verified" — return no candidates (→ false downstream).
  if (!Number.isInteger(amountCents) || amountCents <= 0) return [];

  const dollars = Math.floor(amountCents / 100); // integer division — no float
  const cents = amountCents % 100; // 0–99, integer
  const centsStr = String(cents).padStart(2, "0");

  const plainInt = String(dollars); // "1234"
  const groupedInt = withThousands(plainInt); // "1,234"

  const out = new Set<string>();
  // Cents forms — always emitted (the canonical two-decimal money rendering).
  out.add(`${plainInt}.${centsStr}`); // 1234.56
  out.add(`${groupedInt}.${centsStr}`); // 1,234.56
  out.add(`$${plainInt}.${centsStr}`); // $1234.56
  out.add(`$${groupedInt}.${centsStr}`); // $1,234.56
  out.add(`$ ${plainInt}.${centsStr}`); // $ 1234.56 (space after $)
  out.add(`$ ${groupedInt}.${centsStr}`); // $ 1,234.56

  // Whole-dollar-only: integer-dollar forms ($440 for a $440.00 line).
  if (cents === 0) {
    out.add(plainInt); // 1234
    out.add(groupedInt); // 1,234
    out.add(`$${plainInt}`); // $1234
    out.add(`$${groupedInt}`); // $1,234
    out.add(`$ ${plainInt}`); // $ 1234
    out.add(`$ ${groupedInt}`); // $ 1,234
  }

  return Array.from(out);
}

/**
 * True iff the integer-cents amount appears VERBATIM in rawText in any conventional money
 * rendering (see verbatimCandidates). Each candidate is matched with digit boundaries so a
 * shorter amount can never match inside a longer digit run:
 *   - a LEFT boundary: the char before the first digit of the candidate must not be a digit
 *     (so "440.00" doesn't match the "440.00" tail of "1,440.00", and "1234" doesn't match
 *     the "1234" inside "123456") — and must not be a "," or "." either (so "234.56" can't
 *     match inside "1,234.56").
 *   - a RIGHT boundary: the char after the last digit must not be a digit (so a bare "1234"
 *     integer-dollar candidate doesn't match inside "12345"), and for a WHOLE-dollar integer
 *     candidate ("1,234") must not be a "." (so "1,234" doesn't spuriously "verify" against a
 *     "1,234.56" in the text — that is a DIFFERENT amount).
 *
 * The "$" of a $-led candidate is a literal, so "$440" only matches where a "$" precedes the
 * digits; the left-digit-boundary still applies to the digits after the "$".
 */
export function amountAppearsVerbatim(amountCents: number, rawText: string): boolean {
  if (typeof rawText !== "string" || rawText === "") return false;
  const candidates = verbatimCandidates(amountCents);
  if (candidates.length === 0) return false;

  for (const cand of candidates) {
    // Left boundary: the candidate must NOT be a FRAGMENT of a larger number — never
    // immediately preceded by a digit or a dot, and never by a THOUSANDS-SEPARATOR comma.
    // A separator comma is one preceded by a 1–3 digit GROUP ("1,234.56" → ",234.56" tail:
    // "1," qualifies; "$3,500" → "500": "3," qualifies) or sandwiched between groups
    // (",ddd," — "1,234,567.89" → "567.89": ",234," qualifies). A comma after a 4+-digit
    // run is a field DELIMITER, not grouping — the golden corpus caught guard-1 over-
    // flagging EVERY Cox CSV row ("10575115856,300.00": the id's trailing digit precedes
    // the comma), which silently killed CSV auto-booking. Known conservative edge: a CSV
    // whose column right before the amount is EXACTLY 3 digits still reads as grouping →
    // flags → ambiguous (safe direction, human step). "$"-led candidates begin with "$";
    // the boundary still guards their digits.
    const hasCents = /\.\d{2}$/.test(cand); // a cents-form candidate ends in ".dd"
    // Right boundary: never a digit; and for a WHOLE-DOLLAR (no-cents) candidate, never a "."
    // (so "1,234" is not accepted against "1,234.56") NOR a comma that starts another
    // THOUSANDS GROUP (",ddd") — without that, "$1,000" grounds against "$1,000,000.00" and
    // a fabricated "$3.00" against "$3,500" (skeptic-caught booking bypass: an LLM-
    // hallucinated per-load amount could verify against a bulk total and book). A prose
    // comma ("$500, thanks") stays legal — only ",digit{3}" is a continuation. A cents
    // candidate already ends in the two decimals, so only the no-more-digit guard applies.
    const rightBoundary = hasCents ? "(?!\\d)" : "(?![\\d.]|,\\d{3})";
    // A THOUSANDS GROUP never follows a decimal point: "0.00,550.00" is two CSV cells, not the
    // number "0.00550.00". Excluding "." from the char before the group is what lets a real Cox
    // Supplier Details Letter ground its amounts — its row reads ",,0.00,550.00,550.00,BASE",
    // so the preceding cell's fractional "00" was read as grouping and EVERY row came back
    // amountUnverified → capped at ambiguous → never auto-bookable (measured 2026-08-17).
    // "1,550.00" is unaffected: its "1" is preceded by start/non-digit-non-dot, so a genuine
    // grouped total still refuses to ground a fabricated "550.00".
    const re = new RegExp(
      `(?<![\\d.])(?<!(?:^|[^\\d.])\\d{1,3},)(?<!,\\d{3},)${escapeRegex(cand)}${rightBoundary}`,
      "m"
    );
    if (re.test(rawText)) return true;
  }
  return false;
}
