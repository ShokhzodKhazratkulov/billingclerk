import { describe, expect, it } from "vitest";
import { INSPECTION_PHASES } from "@/lib/inspection-shared";
import {
  CLAIM_ADJUDICATED_STATUSES,
  CLAIM_COST_CATEGORIES,
  CLAIM_COST_CATEGORY_LABELS,
  CLAIM_COST_DIRECTION_LABELS,
  CLAIM_COST_DIRECTIONS,
  CLAIM_EDITABLE_STATUSES,
  CLAIM_LINK_PHASES,
  CLAIM_LIVE_STATUSES,
  CLAIM_STATUS_LABELS,
  CLAIM_STATUSES,
  CLAIM_TRANSITIONS,
  CLAIM_TYPE_LABELS,
  CLAIM_TYPES,
  canTransitionClaim,
  isAddingDirection,
  isSubtractingDirection,
} from "./claim-kinds";

/**
 * §8.17 pure-module unit tests for the claim vocabulary: labels are total
 * over every member, the transition table has the shape §3 declares, and the
 * link-phase list equals INSPECTION_PHASES (imported HERE, in the test — the
 * module itself stays a zero-import leaf).
 */
describe("claim-kinds — vocabulary totality", () => {
  it("every claim type, status, category and direction has a label", () => {
    for (const t of CLAIM_TYPES) expect(CLAIM_TYPE_LABELS[t]).toBeTruthy();
    for (const s of CLAIM_STATUSES) expect(CLAIM_STATUS_LABELS[s]).toBeTruthy();
    for (const c of CLAIM_COST_CATEGORIES) expect(CLAIM_COST_CATEGORY_LABELS[c]).toBeTruthy();
    for (const d of CLAIM_COST_DIRECTIONS) expect(CLAIM_COST_DIRECTION_LABELS[d]).toBeTruthy();
  });

  it("CLAIM_LINK_PHASES equals INSPECTION_PHASES (duplicated to keep the leaf, pinned here)", () => {
    expect([...CLAIM_LINK_PHASES]).toEqual([...INSPECTION_PHASES]);
  });

  it("the editable, live and adjudicated sets are subsets of CLAIM_STATUSES and disjoint where the schema says so", () => {
    const all = new Set<string>(CLAIM_STATUSES);
    for (const s of CLAIM_EDITABLE_STATUSES) expect(all.has(s)).toBe(true);
    for (const s of CLAIM_LIVE_STATUSES) expect(all.has(s)).toBe(true);
    for (const s of CLAIM_ADJUDICATED_STATUSES) expect(all.has(s)).toBe(true);
    // Claim_adjudication_check: Open/Submitted MUST be null; Approved/Denied/Closed MUST be non-null.
    for (const s of CLAIM_EDITABLE_STATUSES) expect(CLAIM_ADJUDICATED_STATUSES.has(s)).toBe(false);
    expect(CLAIM_LIVE_STATUSES.has("Voided")).toBe(false);
    expect([...CLAIM_LIVE_STATUSES].sort()).toEqual(
      CLAIM_STATUSES.filter((s) => s !== "Voided").sort()
    );
  });
});

describe("claim-kinds — transition table shape", () => {
  it("is total over CLAIM_STATUSES and every target is a member", () => {
    const members = new Set<string>(CLAIM_STATUSES);
    for (const s of CLAIM_STATUSES) {
      expect(Array.isArray(CLAIM_TRANSITIONS[s])).toBe(true);
      for (const to of CLAIM_TRANSITIONS[s]) expect(members.has(to)).toBe(true);
    }
    expect(Object.keys(CLAIM_TRANSITIONS).sort()).toEqual([...CLAIM_STATUSES].sort());
  });

  it("Closed and Voided are terminal", () => {
    expect(CLAIM_TRANSITIONS.Closed).toEqual([]);
    expect(CLAIM_TRANSITIONS.Voided).toEqual([]);
    for (const to of CLAIM_STATUSES) {
      expect(canTransitionClaim("Closed", to)).toBe(false);
      expect(canTransitionClaim("Voided", to)).toBe(false);
    }
  });

  it("canTransitionClaim follows the table and refuses unknown statuses", () => {
    expect(canTransitionClaim("Open", "Submitted")).toBe(true);
    expect(canTransitionClaim("Submitted", "Approved")).toBe(true);
    expect(canTransitionClaim("Approved", "Open")).toBe(false);
    expect(canTransitionClaim("Denied", "Approved")).toBe(false);
    expect(canTransitionClaim("Nope", "Open")).toBe(false);
    expect(canTransitionClaim("Open", "Nope")).toBe(false);
  });

  it("adjudicated statuses are exactly those reachable only through Approved/Denied", () => {
    // Approved and Denied are entered from Submitted; Closed is entered only from them.
    const enteredFromSubmitted = new Set(CLAIM_TRANSITIONS.Submitted);
    expect(enteredFromSubmitted.has("Approved")).toBe(true);
    expect(enteredFromSubmitted.has("Denied")).toBe(true);
    expect(CLAIM_TRANSITIONS.Approved).toContain("Closed");
    expect(CLAIM_TRANSITIONS.Denied).toContain("Closed");
    expect(CLAIM_TRANSITIONS.Open).not.toContain("Closed");
    expect(CLAIM_TRANSITIONS.Submitted).not.toContain("Closed");
    expect([...CLAIM_ADJUDICATED_STATUSES].sort()).toEqual(["Approved", "Closed", "Denied"]);
  });
});

describe("claim-kinds — sign sets", () => {
  it("Cost adds and Recovery subtracts; nothing else is either", () => {
    expect(isAddingDirection("Cost")).toBe(true);
    expect(isSubtractingDirection("Cost")).toBe(false);
    expect(isSubtractingDirection("Recovery")).toBe(true);
    expect(isAddingDirection("Recovery")).toBe(false);
    expect(isAddingDirection("Refund")).toBe(false);
    expect(isSubtractingDirection("Refund")).toBe(false);
  });
});
