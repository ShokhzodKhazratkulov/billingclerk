import { describe, it, expect } from "vitest";
import {
  INBOX_INVALIDATION_TARGET_LIST,
  inboxCountKey,
  inboxDetailKey,
  inboxInvalidationKeys,
  inboxKey,
  mintInboxIdempotencyKey,
} from "./use-inbox-actions";
import { INBOX_ACTIONS, findInboxAction, type InboxActionDefinition } from "@/lib/inbox/actions/catalog";

/**
 * C-4, on the client half.
 *
 * The catalog DECLARES what an action invalidates; this file proves the
 * declaration RESOLVES — a declared target with no key behind it is a
 * cache-coherence bug that looks exactly like a correct declaration.
 */

describe("inbox action invalidations (C-4)", () => {
  it("resolves EVERY declared invalidation target to a real query key (totality)", () => {
    for (const target of INBOX_INVALIDATION_TARGET_LIST) {
      const action = { invalidates: [target] } as unknown as InboxActionDefinition;
      const keys = inboxInvalidationKeys(action);
      expect(keys, target).toHaveLength(1);
      expect(Array.isArray(keys[0]), target).toBe(true);
      expect((keys[0] as unknown[]).length, target).toBeGreaterThan(0);
    }
  });

  it("gives EVERY shipped action at least the list key and one entity key", () => {
    for (const action of INBOX_ACTIONS) {
      const keys = inboxInvalidationKeys(action).map((k) => JSON.stringify(k));
      expect(keys, action.id).toContain(JSON.stringify(inboxKey));
      expect(keys.length, action.id).toBeGreaterThan(1);
    }
  });

  it("keeps the nav-badge count reachable from every action (a badge that lags its page is C-4)", () => {
    for (const action of INBOX_ACTIONS) {
      const keys = inboxInvalidationKeys(action).map((k) => JSON.stringify(k));
      expect(keys, action.id).toContain(JSON.stringify(inboxCountKey));
    }
  });

  it("scopes the detail key by item", () => {
    expect(inboxDetailKey("item1")).toEqual(["inbox", "detail", "item1"]);
    expect(inboxDetailKey("item1")).not.toEqual(inboxDetailKey("item2"));
  });
});

describe("idempotency key minting", () => {
  const snooze = findInboxAction("item.snooze") as InboxActionDefinition;

  it("carries the (item, action, version) scope so a key says what it is worth", () => {
    expect(mintInboxIdempotencyKey("item1", snooze).startsWith("item1:item.snooze:v1:")).toBe(true);
  });

  it("mints a DISTINCT key per intent — reuse is the CALLER's decision, not an accident", () => {
    // The same call twice is a NEW intent (a re-decision of the same card).
    // Reuse across a retry/double-click happens because the caller holds ONE
    // minted key in the mutation VARIABLES, not because minting is stable.
    expect(mintInboxIdempotencyKey("item1", snooze)).not.toBe(
      mintInboxIdempotencyKey("item1", snooze)
    );
  });

  it("never exceeds the 200-character bound the route enforces", () => {
    const key = mintInboxIdempotencyKey("i".repeat(300), snooze);
    expect(key.length).toBeLessThanOrEqual(200);
  });
});
