import { describe, expect, it } from "vitest";
import {
  COD_OUTCOMES,
  CONFIRMED_AS_PROPOSED,
  codOutcomeReason,
  inferCodOutcome,
  isCodOutcome,
  parseAppliedCents,
} from "./cod-outcome";

describe("codOutcomeReason", () => {
  it("stamps the shared finalize-dialog vocabulary for full/none", () => {
    // Must stay in lockstep with cod-reconcile-dialog.tsx so audit queries
    // see one vocabulary regardless of which surface recorded the cash.
    expect(codOutcomeReason("full", 12_345, "")).toBe(
      "COD collected in full from driver"
    );
    expect(codOutcomeReason("none", 0, "")).toBe(
      "COD not collected from driver"
    );
  });

  it("embeds the applied amount for partial", () => {
    expect(codOutcomeReason("partial", 50_050, "")).toBe(
      "COD partially collected — $500.50"
    );
  });

  it("appends trimmed optional detail as a suffix", () => {
    expect(codOutcomeReason("full", 0, "  envelope #3  ")).toBe(
      "COD collected in full from driver — envelope #3"
    );
    expect(codOutcomeReason("office", 0, "dispatcher took cash")).toBe(
      "COD collected by office — dispatcher took cash"
    );
    expect(codOutcomeReason("partial", 1_000, "rest next week")).toBe(
      "COD partially collected — $10.00 — rest next week"
    );
  });

  it("requires >=3 chars of detail for 'other' and returns null otherwise", () => {
    expect(codOutcomeReason("other", 0, "driver disputes the amount")).toBe(
      "driver disputes the amount"
    );
    expect(codOutcomeReason("other", 0, "")).toBeNull();
    expect(codOutcomeReason("other", 0, "  ab ")).toBeNull();
  });

  it("every generated reason satisfies the server's min(3) validation", () => {
    for (const { value } of COD_OUTCOMES) {
      const reason = codOutcomeReason(value, 100, value === "other" ? "abc" : "");
      expect(reason).not.toBeNull();
      expect(reason!.trim().length).toBeGreaterThanOrEqual(3);
    }
    expect(CONFIRMED_AS_PROPOSED.trim().length).toBeGreaterThanOrEqual(3);
  });
});

describe("inferCodOutcome", () => {
  it("round-trips every generated reason back to its outcome", () => {
    for (const { value } of COD_OUTCOMES) {
      const reason = codOutcomeReason(value, 5_000, value === "other" ? "driver disputes" : "");
      expect(inferCodOutcome(reason!).outcome).toBe(value);
    }
  });

  it("round-trips the detail suffix", () => {
    const reason = codOutcomeReason("none", 0, "chasing next week")!;
    expect(inferCodOutcome(reason)).toEqual({ outcome: "none", detail: "chasing next week" });
    const partial = codOutcomeReason("partial", 1_000, "rest Friday")!;
    expect(inferCodOutcome(partial)).toEqual({ outcome: "partial", detail: "rest Friday" });
  });

  it("maps CONFIRMED_AS_PROPOSED to a fresh 'full' default", () => {
    expect(inferCodOutcome(CONFIRMED_AS_PROPOSED)).toEqual({ outcome: "full", detail: "" });
  });

  it("handles the finalize-dialog partial format without inventing detail", () => {
    expect(inferCodOutcome("COD partially collected — $10.00 of $20.00")).toEqual({
      outcome: "partial",
      detail: "",
    });
  });

  it("preserves legacy free-text reasons as 'other'", () => {
    expect(inferCodOutcome("adsad")).toEqual({ outcome: "other", detail: "adsad" });
  });
});

describe("isCodOutcome", () => {
  it("accepts registry values and rejects garbage", () => {
    expect(isCodOutcome("full")).toBe(true);
    expect(isCodOutcome("partial")).toBe(true);
    expect(isCodOutcome("adsad")).toBe(false);
    expect(isCodOutcome("")).toBe(false);
  });
});

describe("parseAppliedCents", () => {
  it("parses plain and formatted dollar strings", () => {
    expect(parseAppliedCents("125.50")).toBe(12_550);
    expect(parseAppliedCents("$1,250.50")).toBe(125_050);
    expect(parseAppliedCents(".5")).toBe(50);
  });

  it("treats $0 as valid (policy 'off' proposes exactly $0)", () => {
    expect(parseAppliedCents("0")).toBe(0);
    expect(parseAppliedCents("0.00")).toBe(0);
  });

  it("returns NaN for garbage instead of silently booking $0 (C-5)", () => {
    expect(parseAppliedCents("")).toBeNaN();
    expect(parseAppliedCents("abc")).toBeNaN();
    expect(parseAppliedCents("12x")).toBeNaN();
    expect(parseAppliedCents("-5")).toBeNaN();
    expect(parseAppliedCents("1.2.3")).toBeNaN();
  });
});
