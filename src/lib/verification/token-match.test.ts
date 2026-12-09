import { describe, it, expect } from "vitest";
import { grossVariants, findGross, findVin, MIN_JUDGEABLE_CHARS } from "./token-match";

/**
 * v1.2 PURE token matcher — the exhaustive corner suite. grossVariants builds the
 * printed forms of an integer-cents amount; findGross/findVin are TRI-STATE (true /
 * false=searched+absent / null=too-thin-to-judge). Under-flag discipline is pinned:
 * only an explicit "searched readable text and absent" returns false.
 */

// A body comfortably over the MIN_JUDGEABLE_CHARS floor, so the tri-state gate never
// swallows a real match/miss. The tokens under test are appended per-case.
const PAD = "RATE CONFIRMATION — carrier ABC — origin Dallas TX — destination Phoenix AZ — ";

describe("grossVariants — printed forms of an integer-cents amount", () => {
  it("whole hundreds ($6.00 = 600¢) → 2-decimal (signed+unsigned) + currency-SIGNED no-decimal", () => {
    const v = grossVariants(600);
    // 2-decimal forms are safe unsigned (the ".00" tail is a strong dollar signal).
    expect(v).toContain("6.00");
    expect(v).toContain("$6.00");
    expect(v).toContain("$ 6.00");
    // No-decimal whole-dollar forms exist ONLY behind a currency sign (F1) — a bare
    // "6" would false-confirm inside an unrelated digit run.
    expect(v).toContain("$6");
    expect(v).toContain("$ 6");
    expect(v).not.toContain("6");
  });

  it("thousands ($1,200.00 = 120000¢) → un-separated, comma AND space-separated forms", () => {
    const v = grossVariants(120000);
    // un-separated 2-decimal (safe unsigned)
    expect(v).toContain("1200.00");
    expect(v).toContain("$1200.00");
    // thousands-separated with a COMMA
    expect(v).toContain("1,200.00");
    expect(v).toContain("$1,200.00");
    expect(v).toContain("$ 1,200.00");
    // thousands-separated with a SPACE (OCR'd PDF text layers / non-US templates, F4)
    expect(v).toContain("1 200.00");
    expect(v).toContain("$1 200.00");
    // no-decimal whole-dollar forms are currency-SIGNED only (F1) — no bare "1200"/"1,200"
    expect(v).toContain("$1,200");
    expect(v).toContain("$1 200");
    expect(v).not.toContain("1200");
    expect(v).not.toContain("1,200");
    expect(v).not.toContain("1 200");
  });

  it("non-whole cents ($60.50 = 6050¢) → only 2-decimal forms (NO bare '60')", () => {
    const v = grossVariants(6050);
    expect(v).toContain("60.50");
    expect(v).toContain("$60.50");
    expect(v).toContain("$ 60.50");
    // A bare dollar integer would false-match unrelated "$60"-somethings → excluded.
    expect(v).not.toContain("60");
    expect(v).not.toContain("$60");
  });

  it("single cent padding ($60.05 = 6005¢) → '.05' not '.5'", () => {
    const v = grossVariants(6005);
    expect(v).toContain("60.05");
    expect(v).not.toContain("60.5");
  });

  it("non-positive / non-finite cents → empty (nothing to look for)", () => {
    expect(grossVariants(0)).toEqual([]);
    expect(grossVariants(-500)).toEqual([]);
    expect(grossVariants(NaN)).toEqual([]);
    expect(grossVariants(Infinity)).toEqual([]);
  });
});

describe("findGross — tri-state", () => {
  it("finds a plain thousands amount printed WITH a comma", () => {
    expect(findGross(`${PAD} total rate: $1,200.00 net 30`, 120000)).toBe(true);
  });

  it("finds the SAME amount printed WITHOUT a comma", () => {
    expect(findGross(`${PAD} total rate: 1200.00 net 30`, 120000)).toBe(true);
  });

  it("finds a whole-dollar amount printed WITHOUT decimals but WITH a currency sign", () => {
    expect(findGross(`${PAD} agreed rate $600 all in`, 60000)).toBe(true);
    expect(findGross(`${PAD} agreed rate $ 600 all in`, 60000)).toBe(true);
  });

  it("finds a whole-dollar amount printed WITH a .00 tail (no sign needed)", () => {
    expect(findGross(`${PAD} agreed rate 600.00 usd all in`, 60000)).toBe(true);
  });

  it("finds a thousands whole-dollar with a sign but no decimals ($1,200)", () => {
    expect(findGross(`${PAD} flat rate $1,200 all in`, 120000)).toBe(true);
  });

  it("returns FALSE when the amount is genuinely absent from readable text", () => {
    // $600 claimed, but the doc prints $500 — searched, absent.
    expect(findGross(`${PAD} agreed rate $500.00 all in`, 60000)).toBe(false);
  });

  // ── F1: a bare unsigned dollar run must NOT false-confirm a misparsed gross ──
  it("F1: does NOT confirm a misparsed $600 against '600 miles' + a real $500 rate", () => {
    // The parser MISPARSED gross as $600 (60000¢); doc's real rate is $500, and its only
    // '600' is 'Total distance 600 miles'. A raw includes('600') would false-confirm
    // and silently suppress the parse-unconfirmed card. Must be false (searched+absent).
    expect(
      findGross(`${PAD} Total distance 600 miles. Line haul rate $500.00 all in`, 60000)
    ).toBe(false);
  });

  it("F1: does NOT confirm a misparsed $26,000 against a '26000 lbs' weight run", () => {
    expect(findGross(`${PAD} weight 26000 lbs, agreed rate $500.00 all in`, 2600000)).toBe(false);
  });

  it("F1: does NOT confirm a bare unsigned '600' (no sign, no .00) — under-flag, not over-confirm", () => {
    // Ambiguous with a mileage/PO/zip run; correctness outranks the lost recall.
    expect(findGross(`${PAD} agreed rate 600 usd all in`, 60000)).toBe(false);
  });

  it("F1: matches at a value boundary — '600.00' does not confirm inside '3600.00'", () => {
    expect(findGross(`${PAD} unrelated 3600.00 mention, rate $500.00 all in`, 60000)).toBe(false);
  });

  it("F1: matches at a value boundary — '$1,200.00' does not confirm inside '$11,200.00'", () => {
    expect(findGross(`${PAD} unrelated $11,200.00 mention, rate $500.00 all in`, 120000)).toBe(false);
  });

  // ── F2: a rounded odd-decimal rate is unknowable, not absent — null over a false card ──
  it("F2: a doc printing a 3-decimal rate for a correctly-rounded gross returns NULL, not false", () => {
    // Doc prints '1250.505'; the parser extracted it correctly; toCentsStrict rounds to
    // 125051¢, whose only variant is '1250.51'. The literal '1250.505' isn't a variant,
    // but the SAME dollars followed by a decimal means the gross is plausibly right and
    // merely reprinted — return null (unknown), never a wrong 'absent' card.
    expect(findGross(`${PAD} line haul rate 1250.505 for the load`, 125051)).toBeNull();
  });

  it("F2: a doc printing a 1-decimal rate ('1250.5') returns NULL, not false", () => {
    expect(findGross(`${PAD} line haul rate 1250.5 for the load`, 125050)).toBeNull();
  });

  it("F2: the null-guard does NOT swallow a genuine mismatch (doc $500, claim $600)", () => {
    expect(findGross(`${PAD} agreed rate $500.00 all in`, 60000)).toBe(false);
  });

  // ── F4: space-separated thousands are a legitimate printed form → confirm, not flag ──
  it("F4: finds a space-separated thousands amount ('1 200.00')", () => {
    expect(findGross(`${PAD} total 1 200.00 for the line-haul`, 120000)).toBe(true);
  });

  it("returns NULL when text is under the judgeable floor (thin/blank layer)", () => {
    const thin = "$600.00"; // way under MIN_JUDGEABLE_CHARS
    expect(thin.length).toBeLessThan(MIN_JUDGEABLE_CHARS);
    expect(findGross(thin, 60000)).toBeNull();
  });

  it("returns NULL for a null/absent claim (nothing to search for)", () => {
    expect(findGross(`${PAD} some readable body text here`, null)).toBeNull();
    expect(findGross(`${PAD} some readable body text here`, 0)).toBeNull();
  });

  it("returns NULL for a non-string haystack (defensive)", () => {
    expect(findGross(undefined as unknown as string, 60000)).toBeNull();
  });

  it("does NOT false-match $60.50's dollars for a claimed whole $60 (F1 fixed)", () => {
    // A whole-dollar claim ($60.00 = 6000¢) no longer emits a bare '60' variant — the
    // no-decimal form is currency-SIGNED only. So the doc's '$60.50' cannot be mistaken
    // for a claimed $60: the correctly-parsed $60.50 confirms, and a wrong $70 claim
    // against that same '$60.50' doc reads absent (false). The old 'known limitation'
    // where a whole-dollar claim's bare integer matched a longer amount is closed.
    expect(findGross(`${PAD} the agreed line-haul is $60.50 flat`, 6050)).toBe(true);
    expect(findGross(`${PAD} the agreed line-haul is $60.50 flat`, 7000)).toBe(false);
    // A claimed whole $60 against a doc that prints only '$60.50' → same-dollars+decimal
    // ⇒ null (rounding/format ambiguity, F2), never a wrong 'absent'. (No '$60' or
    // '60.00' is literally printed, so it can't be a true either.)
    expect(findGross(`${PAD} the agreed line-haul is $60.50 flat`, 6000)).toBeNull();
  });
});

describe("findVin — tri-state, dashes/spaces/case tolerant", () => {
  const VIN = "1HGCM82633A004352"; // 17 chars

  it("finds an exact contiguous VIN, case-insensitive", () => {
    expect(findVin(`${PAD} vin ${VIN.toLowerCase()} year 2019`, VIN)).toBe(true);
  });

  it("finds a VIN printed with dashes/spaces INSIDE it (OCR grouping)", () => {
    expect(findVin(`${PAD} VIN: 1HGCM 8263 3A-004352 unit 1`, VIN)).toBe(true);
  });

  it("returns FALSE when the VIN is absent from readable text", () => {
    expect(findVin(`${PAD} vin 5XYZH4AG0JH000000 year 2018`, VIN)).toBe(false);
  });

  it("returns NULL for a partial/non-17-char claim (not judgeable)", () => {
    expect(findVin(`${PAD} lots of readable body text here`, "1HGCM82633A")).toBeNull(); // 11 chars
    expect(findVin(`${PAD} lots of readable body text here`, "")).toBeNull();
  });

  it("returns NULL when text is under the judgeable floor", () => {
    expect(findVin(VIN, VIN)).toBeNull(); // 17 chars < MIN_JUDGEABLE_CHARS
  });

  it("returns NULL for a null claim / non-string haystack", () => {
    expect(findVin(`${PAD} readable body`, null)).toBeNull();
    expect(findVin(123 as unknown as string, VIN)).toBeNull();
  });

  it("a 17-char claim with internal dashes still normalizes to a clean match", () => {
    // The claim side carries dashes too — normalized to 17 chars, then matched.
    expect(findVin(`${PAD} vin ${VIN} on file`, "1HGCM-8263-3A00-4352")).toBe(true);
  });
});
