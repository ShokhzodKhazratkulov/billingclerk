import { describe, it, expect } from "vitest";

/**
 * reply-decide.ts — R2 deterministic classification → proposal decision. Pins the
 * C-2 guard: the (kind, confidence, correlation) → actionType mapping and the 0.6
 * threshold live in CODE, never in the model. A specific reply-* actionType requires
 * ALL of a mappable kind, confidence ≥ threshold, AND a correlated customer; anything
 * short of that stays "reply-review" (but still RECORDS the classification).
 */

import { decideReplyProposal } from "./reply-decide";

describe("decideReplyProposal — deterministic actionType mapping", () => {
  it("null parse → reply-review with all parsed fields null (R1 behavior)", () => {
    const d = decideReplyProposal(null, true);
    expect(d.actionType).toBe("reply-review");
    expect(d.parsedKind).toBeNull();
    expect(d.parsedConfidence).toBeNull();
    expect(d.parsedPromisedDate).toBeNull();
    expect(d.reasoningSuffix).toBe("");
  });

  it("promise_to_pay ≥0.6 + correlated → reply-promise, fields stamped, dated suffix", () => {
    const d = decideReplyProposal({ kind: "promise_to_pay", promisedDate: "2026-07-15", confidence: 0.85 }, true);
    expect(d.actionType).toBe("reply-promise");
    expect(d.parsedKind).toBe("promise_to_pay");
    expect(d.parsedConfidence).toBe(0.85);
    expect(d.parsedPromisedDate).toBe("2026-07-15");
    expect(d.reasoningSuffix).toBe(" Parsed: promise to pay by 2026-07-15 (confidence 0.85).");
  });

  it("claims_paid ≥0.6 + correlated → reply-claims-paid", () => {
    const d = decideReplyProposal({ kind: "claims_paid", promisedDate: null, confidence: 0.9 }, true);
    expect(d.actionType).toBe("reply-claims-paid");
    expect(d.reasoningSuffix).toBe(" Parsed: broker claims already paid (confidence 0.90).");
  });

  it("dispute ≥0.6 + correlated → reply-dispute", () => {
    const d = decideReplyProposal({ kind: "dispute", promisedDate: null, confidence: 0.7 }, true);
    expect(d.actionType).toBe("reply-dispute");
    expect(d.reasoningSuffix).toBe(" Parsed: broker disputes the balance (confidence 0.70).");
  });

  it("exactly AT threshold (0.6) clears the bar", () => {
    const d = decideReplyProposal({ kind: "dispute", promisedDate: null, confidence: 0.6 }, true);
    expect(d.actionType).toBe("reply-dispute");
  });

  it("BELOW threshold (0.59) → reply-review, but the classification is still recorded", () => {
    const d = decideReplyProposal({ kind: "promise_to_pay", promisedDate: "2026-07-15", confidence: 0.59 }, true);
    expect(d.actionType).toBe("reply-review");
    expect(d.parsedKind).toBe("promise_to_pay"); // recorded for a later reviewer
    expect(d.parsedConfidence).toBe(0.59);
    expect(d.parsedPromisedDate).toBe("2026-07-15"); // date recorded even off the steer path
    expect(d.reasoningSuffix).toBe(""); // no suffix — the kind didn't steer the action
  });

  it("UNCORRELATED (no customer) high-confidence promise → reply-review", () => {
    const d = decideReplyProposal({ kind: "promise_to_pay", promisedDate: "2026-07-15", confidence: 0.95 }, false);
    expect(d.actionType).toBe("reply-review");
    expect(d.parsedKind).toBe("promise_to_pay"); // still recorded
    expect(d.reasoningSuffix).toBe("");
  });

  it("question / wrong_contact / other → reply-review even at high confidence", () => {
    for (const kind of ["question", "wrong_contact", "other"] as const) {
      const d = decideReplyProposal({ kind, promisedDate: null, confidence: 0.99 }, true);
      expect(d.actionType).toBe("reply-review");
      expect(d.parsedKind).toBe(kind); // recorded
      expect(d.reasoningSuffix).toBe("");
    }
  });

  it("promise_to_pay with no date → reply-promise with a dateless suffix", () => {
    const d = decideReplyProposal({ kind: "promise_to_pay", promisedDate: null, confidence: 0.8 }, true);
    expect(d.actionType).toBe("reply-promise");
    expect(d.reasoningSuffix).toBe(" Parsed: promise to pay, no date given (confidence 0.80).");
  });
});
