import { describe, it, expect } from "vitest";
import { INBOX_ACTION_IDS, findInboxAction } from "../catalog";
import { INBOX_RESERVED_RESULT_KEYS } from "../../action-result";
import { undeclaredSummaryKeys } from "../handler-contract";
import {
  INBOX_HANDLER_IDS,
  InboxHandlerRegistryError,
  buildInboxHandlerRegistryForTest,
  findInboxHandler,
  type RegisteredInboxHandler,
} from "./index";

/**
 * THE C-8 PARITY PROOF.
 *
 * The catalog is CLIENT-SAFE and the handlers are SERVER-ONLY, so the two halves
 * live in different bundles and can drift with nothing failing: a catalog entry
 * with no handler draws a button that 500s; a handler with no catalog entry is
 * an unreachable effect whose blast radius nobody declared; an `effectClass`
 * disagreement sends an effect down the WRONG LANE.
 *
 * This file imports BOTH halves (it runs in node, where that is legal) and
 * asserts they are equal — and then falsifies each assertion by building a
 * registry that violates it.
 */

const stub: RegisteredInboxHandler = {
  actionId: "item.snooze",
  effectClass: "local",
  summaryKeys: ["suppressedUntil"],
  exposure: () => ({ cents: null, basis: "none" }),
  preconditions: async () => ({ outcome: "fresh", reason: "" }),
  execute: async () => ({ effectRef: null, summary: {} }),
  observe: async () => ({
    changed: true,
    itemState: "Suppressed",
    outcomeCode: "suppressed",
    outcomeRef: null,
    observedState: {},
  }),
};

describe("inbox handler registry parity (C-8)", () => {
  it("the client keyset EQUALS the server handler keyset", () => {
    expect([...INBOX_HANDLER_IDS].sort()).toEqual([...INBOX_ACTION_IDS].sort());
  });

  it("every handler's effectClass matches its catalog entry", () => {
    for (const id of INBOX_ACTION_IDS) {
      const handler = findInboxHandler(id);
      expect(handler, `${id} has no handler`).not.toBeNull();
      expect(handler?.effectClass, id).toBe(findInboxAction(id)?.effectClass);
    }
  });

  it("REFUSES a handler with no catalog entry", () => {
    expect(() =>
      buildInboxHandlerRegistryForTest([{ ...stub, actionId: "ghost.verb" }])
    ).toThrow(/has no catalog entry/);
  });

  it("REFUSES a catalog action with no handler", () => {
    // The stub covers item.snooze only; the other three catalog entries are
    // therefore unhandled.
    expect(() => buildInboxHandlerRegistryForTest([stub])).toThrow(/has no registered handler/);
  });

  it("REFUSES a handler whose effectClass contradicts the catalog (wrong lane)", () => {
    expect(() =>
      buildInboxHandlerRegistryForTest([{ ...stub, effectClass: "remote" } as RegisteredInboxHandler])
    ).toThrow(/dispatched down the wrong lane/);
  });

  it("REFUSES a handler whose summaryKeys collide with the receipt's reserved fields", () => {
    for (const reserved of INBOX_RESERVED_RESULT_KEYS) {
      expect(
        () => buildInboxHandlerRegistryForTest([{ ...stub, summaryKeys: ["ok", reserved] }]),
        reserved
      ).toThrow(/collide with reserved receipt fields/);
    }
  });

  it("every SHIPPED handler declares summaryKeys, and none collides", () => {
    for (const id of INBOX_ACTION_IDS) {
      const handler = findInboxHandler(id);
      expect(handler?.summaryKeys.length, id).toBeGreaterThan(0);
      for (const key of handler?.summaryKeys ?? []) {
        expect(INBOX_RESERVED_RESULT_KEYS, `${id}.${key}`).not.toContain(key);
      }
    }
  });

  it("names the keys a handler wrote but never declared", () => {
    expect(undeclaredSummaryKeys(["a", "b"], { a: 1, b: null })).toEqual([]);
    expect(undeclaredSummaryKeys(["a"], { a: 1, effectRef: "x", zz: true })).toEqual([
      "effectRef",
      "zz",
    ]);
  });

  it("REFUSES duplicate handlers for one action", () => {
    expect(() => buildInboxHandlerRegistryForTest([stub, stub])).toThrow(/duplicate handler/);
  });

  it("throws InboxHandlerRegistryError, not a bare Error", () => {
    expect(() => buildInboxHandlerRegistryForTest([stub])).toThrow(InboxHandlerRegistryError);
  });

  it("resolves an unknown action to null rather than throwing at the boundary", () => {
    expect(findInboxHandler("nope.verb")).toBeNull();
  });
});
