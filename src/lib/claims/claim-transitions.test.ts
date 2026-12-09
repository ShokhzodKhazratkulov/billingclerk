import { describe, expect, it } from "vitest";
import {
  CLAIM_ADJUDICATED_STATUSES,
  CLAIM_STATUSES,
  CLAIM_TRANSITIONS,
  canTransitionClaim,
} from "./claim-kinds";

/**
 * §8.6 PURE half (C-2). The DB half — Closed → Submitted through the real
 * PATCH handler → 409 and an unchanged row — is claim-transition-server.db.test.ts.
 */
describe("claim transitions — the table (C-2)", () => {
  it("is total over CLAIM_STATUSES and every target is a member", () => {
    const members = new Set<string>(CLAIM_STATUSES);
    expect(Object.keys(CLAIM_TRANSITIONS).sort()).toEqual([...CLAIM_STATUSES].sort());
    for (const from of CLAIM_STATUSES) {
      for (const to of CLAIM_TRANSITIONS[from]) expect(members.has(to), `${from} → ${to}`).toBe(true);
    }
  });

  it("Closed and Voided map to [] (terminal)", () => {
    expect(CLAIM_TRANSITIONS.Closed).toEqual([]);
    expect(CLAIM_TRANSITIONS.Voided).toEqual([]);
  });

  it("an adjudication is never reversed: Approved/Denied cannot go back to Open or Submitted", () => {
    expect(canTransitionClaim("Approved", "Open")).toBe(false);
    expect(canTransitionClaim("Approved", "Submitted")).toBe(false);
    expect(canTransitionClaim("Denied", "Open")).toBe(false);
    expect(canTransitionClaim("Denied", "Approved")).toBe(false);
  });

  it("the happy path and the recall are legal; a Closed claim accepts nothing", () => {
    expect(canTransitionClaim("Open", "Submitted")).toBe(true);
    expect(canTransitionClaim("Submitted", "Open")).toBe(true);
    expect(canTransitionClaim("Submitted", "Approved")).toBe(true);
    expect(canTransitionClaim("Submitted", "Denied")).toBe(true);
    expect(canTransitionClaim("Approved", "Closed")).toBe(true);
    expect(canTransitionClaim("Denied", "Closed")).toBe(true);
    for (const to of CLAIM_STATUSES) expect(canTransitionClaim("Closed", to)).toBe(false);
  });

  it("void is a transition like any other, reachable from every non-terminal status and from nowhere else", () => {
    for (const from of ["Open", "Submitted", "Approved", "Denied"]) expect(canTransitionClaim(from, "Voided")).toBe(true);
    expect(canTransitionClaim("Voided", "Voided")).toBe(false);
    expect(canTransitionClaim("Closed", "Voided")).toBe(false);
  });

  it("CLAIM_ADJUDICATED_STATUSES equals the set of statuses reachable only through Approved/Denied", () => {
    // Statuses whose ONLY predecessors are Approved/Denied (plus Approved/Denied themselves).
    const reachableFrom = (target: string) => CLAIM_STATUSES.filter((from) => CLAIM_TRANSITIONS[from].includes(target as never));
    expect(reachableFrom("Closed").sort()).toEqual(["Approved", "Denied"]);
    expect(reachableFrom("Approved")).toEqual(["Submitted"]);
    expect(reachableFrom("Denied")).toEqual(["Submitted"]);
    expect([...CLAIM_ADJUDICATED_STATUSES].sort()).toEqual(["Approved", "Closed", "Denied"]);
  });
});
