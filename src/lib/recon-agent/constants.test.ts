import { describe, expect, it } from "vitest";
import type { MatchResult } from "@/lib/recon-agent/match";
import { reconPriorityTierOverride } from "@/lib/recon-agent/constants";

function result(over: Partial<MatchResult> = {}): MatchResult {
  return {
    outcome: "unmatched",
    evidenceId: "ev-1",
    matchedFinancialsId: null,
    matchedLoadNumber: null,
    claimedRef: "LOAD-100",
    payerLabel: "Acme",
    evidenceAmountCents: 125_000,
    grossRateCents: null,
    signals: { ref: "none", payer: "n/a", amount: "n/a" },
    reason: "No load matches this reference.",
    fingerprint: "v1:test",
    ...over,
  };
}

describe("reconPriorityTierOverride", () => {
  it("routes amountless unmatched evidence to Review", () => {
    expect(reconPriorityTierOverride(result({ evidenceAmountCents: null }))).toBe("Review");
  });

  it("routes reference-less unmatched evidence to Review", () => {
    expect(reconPriorityTierOverride(result({ claimedRef: "   " }))).toBe("Review");
  });

  it("leaves actionable unmatched evidence in its kind-default Today tier", () => {
    expect(reconPriorityTierOverride(result())).toBeUndefined();
  });

  it("never overrides a non-unmatched outcome", () => {
    expect(reconPriorityTierOverride(result({ outcome: "ambiguous" }))).toBeUndefined();
  });
});
