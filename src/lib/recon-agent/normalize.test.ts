import { describe, it, expect } from "vitest";
import {
  normalizeRef,
  normalizePayerName,
  isVinShape,
  expandRawRefCandidates,
  caseInsensitiveRefFilter,
} from "./normalize";

describe("normalizeRef — the ref match key", () => {
  it("strips a leading '#' and whitespace and uppercases", () => {
    expect(normalizeRef("#575112")).toBe("575112");
    expect(normalizeRef("  575112  ")).toBe("575112");
    expect(normalizeRef("abc-123")).toBe("ABC-123");
  });

  it("Manheim/Syngin '10'-prefix equivalence — both forms produce the SAME key", () => {
    // The roadmap's exact example: "10575115856" and "575115856" must collapse.
    expect(normalizeRef("10575115856")).toBe("575115856");
    expect(normalizeRef("575115856")).toBe("575115856");
    expect(normalizeRef("10575115856")).toBe(normalizeRef("575115856"));
  });

  it("'10'-strip works with a leading '#' and whitespace too (both directions)", () => {
    expect(normalizeRef("#10575115856")).toBe(normalizeRef("575115856"));
    expect(normalizeRef(" 10575115856 ")).toBe("575115856");
  });

  it("keeps the RPM dash form intact (dash is part of the id, not noise)", () => {
    expect(normalizeRef("31528-71487")).toBe("31528-71487");
    // A dashed ref is NEVER '10'-stripped even if it starts with 10.
    expect(normalizeRef("10528-71487")).toBe("10528-71487");
    // Two different RPM refs stay distinct.
    expect(normalizeRef("31528-71487")).not.toBe(normalizeRef("31528-71488"));
  });

  it("does NOT over-strip a short '10…' id (remainder below the min length is kept)", () => {
    // "10234" → remaining "234" (3 digits < 6) → keep the whole id, no false collision.
    expect(normalizeRef("10234")).toBe("10234");
    expect(normalizeRef("10234")).not.toBe(normalizeRef("234"));
  });

  it("applies the '10'-strip exactly ONCE (no recursion)", () => {
    // "1010233145" → strip one "10" → "10233145" (does NOT recurse to "233145").
    expect(normalizeRef("1010233145")).toBe("10233145");
  });

  it("does NOT '10'-strip an alphanumeric ref (only pure-numeric)", () => {
    expect(normalizeRef("10ABC5115856")).toBe("10ABC5115856");
  });

  it("returns '' for absent / blank / non-string input (the empty key)", () => {
    expect(normalizeRef(null)).toBe("");
    expect(normalizeRef(undefined)).toBe("");
    expect(normalizeRef("")).toBe("");
    expect(normalizeRef("   ")).toBe("");
    expect(normalizeRef("#")).toBe("");
  });
});

describe("normalizePayerName — the payer match key", () => {
  it("collapses legal-entity suffixes and punctuation to one key", () => {
    expect(normalizePayerName("Manheim, Inc.")).toBe("MANHEIM");
    expect(normalizePayerName("MANHEIM INC")).toBe("MANHEIM");
    expect(normalizePayerName("Manheim")).toBe("MANHEIM");
    expect(normalizePayerName("Manheim, Inc.")).toBe(normalizePayerName("Manheim"));
  });

  it("handles LLC / Corp / Co / Ltd and stacked suffixes", () => {
    expect(normalizePayerName("Acme LLC")).toBe("ACME");
    expect(normalizePayerName("Acme Corp")).toBe("ACME");
    expect(normalizePayerName("Acme Co.")).toBe("ACME");
    expect(normalizePayerName("Acme Co., LLC")).toBe("ACME");
  });

  it("strips internal punctuation/whitespace/&", () => {
    expect(normalizePayerName("R P M")).toBe("RPM");
    expect(normalizePayerName("Cars & Trucks")).toBe("CARSTRUCKS");
  });

  it("does NOT fuzzy-match near-misses (a wrong auto-resolve is the L2 trap)", () => {
    expect(normalizePayerName("Syngin")).not.toBe(normalizePayerName("Syngen"));
  });

  it("returns '' for absent / blank input", () => {
    expect(normalizePayerName(null)).toBe("");
    expect(normalizePayerName(undefined)).toBe("");
    expect(normalizePayerName("")).toBe("");
  });
});

describe("isVinShape — the VIN-ref detector (PR #223)", () => {
  it("accepts a canonical 17-char VIN (the live Manheim case)", () => {
    expect(isVinShape("KM8KNDDFXRU281788")).toBe(true);
    expect(isVinShape("1FMSK7DH7MGA65707")).toBe(true);
  });

  it("rejects the ISO-forbidden letters I / O / Q", () => {
    expect(isVinShape("KM8KNDDFXRU28178I")).toBe(false); // contains I
    expect(isVinShape("KM8KNDDFXRU28178O")).toBe(false); // contains O
    expect(isVinShape("KM8KNDDFXRU28178Q")).toBe(false); // contains Q
  });

  it("rejects wrong lengths and an order id (never mistakes a ref for a VIN)", () => {
    expect(isVinShape("575115856")).toBe(false); // 9-digit order id
    expect(isVinShape("KM8KNDDFXRU28178")).toBe(false); // 16 chars
    expect(isVinShape("KM8KNDDFXRU2817888")).toBe(false); // 18 chars
    expect(isVinShape("31528-71487")).toBe(false); // dashed RPM ref
  });

  it("is total: null/undefined/non-string → false", () => {
    expect(isVinShape(null)).toBe(false);
    expect(isVinShape(undefined)).toBe(false);
    expect(isVinShape("")).toBe(false);
  });
});

// ─── ACV "-T" bill-suffix equivalence (prod 2026-07-10: ACV Peace-of-Mind voucher) ───

import { normalizeRef as nref2 } from "./normalize";

describe("normalizeRef — ACV bill suffix '<loadNumber>-T'", () => {
  it("strips the trailing -T from a substantial numeric bill id (the prod miss)", () => {
    // Real voucher lines: Bill #15751635-T / #15810913-T ↔ TMS loads 15751635 / 15810913.
    expect(nref2("15751635-T")).toBe("15751635");
    expect(nref2("15810913-T")).toBe("15810913");
    expect(nref2("Bill #15751635-T".replace("Bill ", ""))).toBe("15751635"); // "#…" form
  });

  it("keeps a short '-T' id whole (under-strip discipline, same gate as the 10-rule)", () => {
    expect(nref2("123-T")).toBe("123-T");
  });

  it("never touches RPM dashed numeric-numeric refs", () => {
    expect(nref2("31528-71487")).toBe("31528-71487");
  });

  it("composes with the Manheim 10-prefix rule", () => {
    expect(nref2("10575115856-T")).toBe("575115856");
  });
});

// ── ZERO-PAD EQUIVALENCE (audit 2026-08-03) ──────────────────────────────────────────────
// Syngin prints "10"+order id while the TMS stores the SAME order zero-padded. Before this
// rule the two keys never met and 24 real payments ($16,200) matched nothing.
describe("normalizeRef — zero-pad equivalence (Syngin)", () => {
  it("collapses our zero-padded load number onto Syngin's 10-prefixed form", () => {
    expect(normalizeRef("00397324")).toBe("397324");
    expect(normalizeRef("10397324")).toBe("397324");
    expect(normalizeRef("00397324")).toBe(normalizeRef("10397324"));
  });

  it("collapses every open-load pairing the audit measured", () => {
    for (const [stored, printed] of [
      ["00392442", "10392442"],
      ["00392965", "10392965"],
      ["00386731", "10386731"],
      ["00398994", "10398994"],
    ]) {
      expect(normalizeRef(stored)).toBe(normalizeRef(printed));
    }
  });

  it("UNDER-STRIP DISCIPLINE: keeps zeros when too little id would remain", () => {
    // "000123" → "123" is only 3 chars (< MIN_UNPADDED_LEN) → left whole, so two genuinely
    // different short ids can never be collapsed into a false ref collision.
    expect(normalizeRef("000123")).toBe("000123");
  });

  it("NEVER touches a dashed/alphanumeric ref — Montway keeps its leading zeros", () => {
    expect(normalizeRef("002113-1")).toBe("002113-1");
    expect(normalizeRef("0A12345")).toBe("0A12345");
  });

  it("does not disturb a ref that has no leading zero", () => {
    expect(normalizeRef("397324")).toBe("397324");
    expect(normalizeRef("31528-71487")).toBe("31528-71487");
  });
});

// ── expandRawRefCandidates — the PREFILTER candidate expansion (audit 2026-08-03) ────────────
// This is the level the original defect was invisible at: normalizeRef's Step 2c collapsed
// "10397324" and "00397324" onto the SAME KEY ("397324"), and every test above proves that.
// But the live matcher's DB prefilter never queried our stored zero-padded form — it built its
// candidate set from the KEY, not the raw text — so the row was never fetched and the exact
// match this file's Step 2c comment implies never actually happened end to end. These tests
// pin the CANDIDATE SET the prefilter site actually queries with, not just the key.
describe("expandRawRefCandidates — the prefilter candidate expansion (audit 2026-08-03 Syngin defect)", () => {
  it("a purely-numeric key expands to itself + the Manheim/Syngin '10'-pad + zero-padded forms", () => {
    const candidates = expandRawRefCandidates("397324");
    expect(candidates).toContain("397324"); // the already-normalized stored form
    expect(candidates).toContain("10397324"); // Manheim/Syngin's own literal on-the-wire pad
    expect(candidates).toContain("00397324"); // THE FIX: our zero-padded stored form
  });

  it("Syngin's printed ref, re-derived to its match key, reaches our zero-padded stored form", () => {
    // The exact prod trace: evidence claimedRef "10397324" → normalizeRef → key "397324" →
    // candidate set must include "00397324" (the load's actual Load.loadNumber) or the row
    // is never fetched — the bug this PR closes.
    const key = normalizeRef("10397324");
    expect(key).toBe("397324");
    expect(expandRawRefCandidates(key)).toContain("00397324");
  });

  it("REVERSE direction: a zero-padded evidence ref's key still reaches the '10'-prefixed stored form", () => {
    // The mirror case — a load stored under Manheim/Syngin's literal "10"-prefixed form, paid by
    // a remittance that (for whatever reason) prints the zero-padded id instead.
    const key = normalizeRef("00397324");
    expect(key).toBe("397324");
    expect(expandRawRefCandidates(key)).toContain("10397324");
  });

  it("does not expand a dashed/alphanumeric key — RPM/Montway under-strip discipline", () => {
    expect(expandRawRefCandidates("31528-71487")).toEqual(["31528-71487"]);
    expect(expandRawRefCandidates("002113-1")).toEqual(["002113-1"]);
  });

  it("bounds zero-padding at the codebase's own load-id-shape ceiling (11 digits)", () => {
    // An 11-digit key is already at the ceiling shadow.ts/agent-intake.ts's refTokens uses for
    // "load-id-shaped" (\d{6,11}) — no zero-padded variant is generated past it, only the bare
    // key and the "10"-pad (which is a DIFFERENT, unbounded literal convention, not a guessed
    // width).
    const key = "12345678901"; // 11 digits
    const candidates = expandRawRefCandidates(key);
    expect(candidates).toEqual([key, `10${key}`]);
  });

  it("a 6-digit key yields exactly 5 zero-padded variants (widths 7..11) plus itself and the 10-pad", () => {
    const candidates = expandRawRefCandidates("397324");
    // itself + 10-pad + 5 zero-padded widths (7,8,9,10,11) = 7 total.
    expect(candidates).toHaveLength(7);
    expect(candidates.sort()).toEqual(
      [
        "397324",
        "10397324",
        "0397324",
        "00397324",
        "000397324",
        "0000397324",
        "00000397324",
      ].sort()
    );
  });

  it("returns [] for the empty key", () => {
    expect(expandRawRefCandidates("")).toEqual([]);
  });
});

describe("caseInsensitiveRefFilter — shared raw-column prefilter", () => {
  it("preserves every candidate and pins PostgreSQL case-insensitive mode", () => {
    expect(caseInsensitiveRefFilter(new Set(["PAY-ABC123", "00397324"]))).toEqual({
      in: ["PAY-ABC123", "00397324"],
      mode: "insensitive",
    });
  });
});
