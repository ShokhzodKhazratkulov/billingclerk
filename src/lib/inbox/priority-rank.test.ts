import { describe, it, expect } from "vitest";
import { PRIORITY_TIERS } from "./contract";
import {
  PRIORITY_BAND_WIDTH,
  PRIORITY_TIER_BASE,
  inboxPriorityRank,
  tierForRank,
} from "./priority-rank";

/**
 * THE TIER→RANK LAW, pinned.
 *
 * The read path sorts by `priorityRank` and never by `priorityTier` (the sort
 * index does not carry the tier string). That makes this mapping the ONLY thing
 * standing behind "Pipeline outranks every dollar figure" — so it is asserted
 * against the contract's own tier list rather than against a hand-copy, and the
 * band boundaries are proven not to overlap.
 */
describe("inbox priority ranks", () => {
  it("puts Pipeline above every other tier, for every offset in both bands", () => {
    for (const tier of PRIORITY_TIERS) {
      if (tier === "Pipeline") continue;
      // The WORST possible Pipeline rank still beats the BEST rank of any other
      // tier — the guarantee has to hold at the band edges, not just at 0.
      expect(inboxPriorityRank("Pipeline", PRIORITY_BAND_WIDTH - 1)).toBeLessThan(
        inboxPriorityRank(tier, 0)
      );
    }
  });

  it("gives every tier a disjoint band, in the contract's declared order", () => {
    const bases = PRIORITY_TIERS.map((tier) => PRIORITY_TIER_BASE[tier]);
    expect(bases).toEqual([...bases].sort((a, b) => a - b));
    expect(new Set(bases).size).toBe(PRIORITY_TIERS.length);
    for (let i = 1; i < bases.length; i++) {
      expect(bases[i] - bases[i - 1]).toBe(PRIORITY_BAND_WIDTH);
    }
  });

  it("clamps an offset into its band instead of letting it cross into the next tier", () => {
    // A "Later" item that computed a huge offset must NOT be able to arrive in
    // the band above it — that would put it over a real dollar figure.
    expect(inboxPriorityRank("Today", 10_000)).toBeLessThan(
      PRIORITY_TIER_BASE.Today + PRIORITY_BAND_WIDTH
    );
    expect(inboxPriorityRank("Today", -5)).toBe(PRIORITY_TIER_BASE.Today);
  });

  it("throws on a non-integer offset rather than storing an unreasonable rank", () => {
    expect(() => inboxPriorityRank("Now", 1.5)).toThrow(/integer/);
  });

  it("round-trips a rank back to its tier, and reports an out-of-band rank as null", () => {
    for (const tier of PRIORITY_TIERS) {
      expect(tierForRank(inboxPriorityRank(tier, 7))).toBe(tier);
    }
    // A finding — a row whose rank belongs to no declared band — not something
    // to round into the nearest tier.
    expect(tierForRank(PRIORITY_TIERS.length * PRIORITY_BAND_WIDTH)).toBeNull();
    expect(tierForRank(-1)).toBeNull();
    expect(tierForRank(1.5)).toBeNull();
  });
});
