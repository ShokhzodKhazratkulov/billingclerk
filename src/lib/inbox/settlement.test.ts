import { describe, it, expect } from "vitest";
import { settlementFromObservation } from "./settlement";
import { ITEM_STATES } from "./contract";
import type { InboxObservation } from "./actions/handler-contract";

/**
 * OBSERVE-BEFORE-RESOLVE (owner ruling D4), proven exhaustively.
 *
 * `settlementFromObservation` is the ONLY implementation of "may this item
 * resolve", so the law is checkable here without a database: for every possible
 * observation, is `Resolved` reachable without a confirming domain read?
 */

const NOW = new Date("2026-08-19T12:00:00.000Z");

function obs(over: Partial<InboxObservation> = {}): InboxObservation {
  return {
    changed: true,
    itemState: "Resolved",
    outcomeCode: "booked",
    outcomeRef: "fin_1",
    observedState: { paidAmountCents: 12345 },
    ...over,
  };
}

describe("settlementFromObservation", () => {
  it("resolves ONLY on a confirming observation", () => {
    const settled = settlementFromObservation(obs(), "Open", NOW);
    expect(settled).toMatchObject({
      itemState: "Resolved",
      executionState: "Verified",
      outcomeVerified: true,
      resultCode: "ok",
      resolvedAt: NOW,
      outcomeVerifiedAt: NOW,
      driftReason: null,
    });
  });

  it("NEVER resolves when the domain read did not confirm — the item stays open and flagged", () => {
    const settled = settlementFromObservation(obs({ changed: false }), "Open", NOW);
    expect(settled).toMatchObject({
      itemState: "Open",
      executionState: "Unverified",
      outcomeVerified: false,
      resultCode: "ok_unverified",
      resolvedAt: null,
      outcomeVerifiedAt: null,
    });
    expect(settled.driftReason).not.toBeNull();
  });

  it("is UNREACHABLE for Resolved across EVERY observed item state when changed is false", () => {
    for (const state of ITEM_STATES) {
      const settled = settlementFromObservation(
        obs({ changed: false, itemState: state }),
        "Escalated",
        NOW
      );
      expect(settled.itemState, state).not.toBe("Resolved");
      expect(settled.resolvedAt, state).toBeNull();
    }
  });

  it("restores the CLAIMED-FROM state, not a hardcoded Open (no silent de-escalation)", () => {
    expect(settlementFromObservation(obs({ changed: false }), "Escalated", NOW).itemState).toBe(
      "Escalated"
    );
    expect(settlementFromObservation(obs({ changed: false }), "Blocked", NOW).itemState).toBe(
      "Blocked"
    );
  });

  it("REFUSES an observation that asks for Processing — it would strand the item", () => {
    const settled = settlementFromObservation(obs({ itemState: "Processing" }), "Open", NOW);
    expect(settled.itemState).toBe("Open");
    expect(settled.executionState).toBe("Unverified");
    expect(settled.driftReason).toMatch(/would strand the item/);
  });

  it("stamps resolvedAt only for Resolved, and outcomeVerifiedAt from the OBSERVATION", () => {
    const suppressed = settlementFromObservation(obs({ itemState: "Suppressed" }), "Open", NOW);
    expect(suppressed.resolvedAt).toBeNull();
    expect(suppressed.outcomeVerifiedAt).toBe(NOW);
    expect(suppressed.itemState).toBe("Suppressed");
  });

  it("carries the observation's own outcome code and ref through untouched", () => {
    const settled = settlementFromObservation(
      obs({ outcomeCode: "reference_saved", outcomeRef: "fin_9" }),
      "Open",
      NOW
    );
    expect(settled.outcomeCode).toBe("reference_saved");
    expect(settled.outcomeRef).toBe("fin_9");
  });
});
