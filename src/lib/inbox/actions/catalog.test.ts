import { describe, it, expect } from "vitest";
import { z } from "zod";
import {
  assertCatalogLaws,
  INBOX_ACTIONS,
  INBOX_ACTION_ROLES,
  INBOX_ACTION_IDS,
  INBOX_ENTITY_INVALIDATIONS,
  INBOX_INVALIDATION_TARGETS,
  INBOX_LIST_INVALIDATION,
  InboxCatalogError,
  PIPELINE_ACK_WINDOW_HOURS,
  classifyNotBillingArgsSchema,
  findInboxAction,
  inboxIdempotencyScope,
  snoozeArgsSchema,
  type InboxActionDefinition,
} from "./catalog";

/**
 * THE REGISTRY'S LAWS, asserted by CONSTRUCTING catalogs that violate them.
 *
 * A law that is only ever applied to the shipped catalog proves nothing about
 * the law — it proves the shipped catalog happens to comply today. Every case
 * below builds a definition that breaks exactly one rule and asserts the loader
 * REFUSES it, which is the only way to know the guard would fire on the entry
 * that has not been written yet.
 */

function def(over: Partial<InboxActionDefinition> = {}): InboxActionDefinition {
  return {
    id: "test.act",
    version: 1,
    label: "Test",
    description: "A definition built to break exactly one law.",
    input: z.object({}).strict(),
    reasonField: null,
    reasonPrompt: null,
    reasonMinLength: null,
    defaultArgs: {},
    requiredRoles: ["owner"],
    effectClass: "local",
    mutatesMoney: false,
    mutates: ["InboxItem"],
    appliesToKinds: "*",
    bulkEligible: false,
    reversible: true,
    compensatingActionId: null,
    invalidates: ["inbox", "inbox:detail"],
    fromStates: ["Open"],
    ...over,
  };
}

describe("inbox action catalog — the loader's laws", () => {
  it("REFUSES a remote money action with no compensating action (THE headline law)", () => {
    expect(() =>
      assertCatalogLaws([
        def({
          id: "money.remote_send",
          effectClass: "remote",
          mutatesMoney: true,
          mutates: ["Financials"],
          compensatingActionId: null,
        }),
      ])
    ).toThrow(/must declare a compensating action/);
  });

  it("ACCEPTS a remote money action that declares one", () => {
    expect(() =>
      assertCatalogLaws([
        def({
          id: "money.remote_send",
          effectClass: "remote",
          mutatesMoney: true,
          mutates: ["Financials"],
          compensatingActionId: "money.reverse",
        }),
        def({ id: "money.reverse", mutatesMoney: true, mutates: ["Financials"] }),
      ])
    ).not.toThrow();
  });

  it("refuses a compensating action that is not registered", () => {
    expect(() => assertCatalogLaws([def({ compensatingActionId: "nope.missing" })])).toThrow(
      /is not registered/
    );
  });

  it("refuses an action whose only durable trace is the command ledger", () => {
    expect(() => assertCatalogLaws([def({ mutates: ["InboxCommand"] })])).toThrow(
      /RECEIPT, never an effect/
    );
    expect(() => assertCatalogLaws([def({ mutates: [] })])).toThrow(/mutates is empty/);
  });

  it("refuses a money action that writes only the spine", () => {
    expect(() =>
      assertCatalogLaws([def({ mutatesMoney: true, mutates: ["InboxItem"] })])
    ).toThrow(/Money is NOT in the spine/);
  });

  it("refuses a fromState that is terminal or claimed", () => {
    expect(() => assertCatalogLaws([def({ fromStates: ["Resolved"] })])).toThrow(
      /not a decidable state/
    );
    expect(() => assertCatalogLaws([def({ fromStates: ["Processing"] })])).toThrow(
      /not a decidable state/
    );
  });

  it("refuses duplicate ids, empty roles, and malformed ids", () => {
    expect(() => assertCatalogLaws([def(), def()])).toThrow(/duplicate/);
    expect(() => assertCatalogLaws([def({ requiredRoles: [] })])).toThrow(/requiredRoles is empty/);
    expect(() => assertCatalogLaws([def({ id: "NotSnakeCase" })])).toThrow(/family.verb/);
    expect(() => assertCatalogLaws([def({ version: 0 })])).toThrow(/version must be/);
  });

  it("keeps every reason dialog aligned with the action declaration", () => {
    expect(() =>
      assertCatalogLaws([
        def({ reasonField: "reason", reasonPrompt: null, reasonMinLength: null }),
      ])
    ).toThrow(/needs a reasonPrompt/);
    expect(() =>
      assertCatalogLaws([
        def({ reasonField: null, reasonPrompt: "Why?", reasonMinLength: 4 }),
      ])
    ).toThrow(/must be null/);
    expect(() =>
      assertCatalogLaws([
        def({ reasonField: "reason", reasonPrompt: "Why?", reasonMinLength: 0 }),
      ])
    ).toThrow(/reasonMinLength/);
  });

  it("refuses malformed or conflicting connector input declarations", () => {
    expect(() =>
      assertCatalogLaws([
        def({
          connectorInputFields: [
            {
              name: "Customer-ID",
              type: "string",
              required: true,
              maxLength: 60,
              selection: "suggested_customer",
              description: "Choose a customer.",
              itemFallback: null,
            },
          ],
        }),
      ])
    ).toThrow(/lower camel case/);
    expect(() =>
      assertCatalogLaws([
        def({
          defaultArgs: { customerId: "customer-1" },
          connectorInputFields: [
            {
              name: "customerId",
              type: "string",
              required: false,
              maxLength: 60,
              selection: "suggested_customer",
              description: "Choose a customer.",
              itemFallback: "customerId",
            },
          ],
        }),
      ])
    ).toThrow(/duplicates a default arg/);
  });

  it("refuses an action that does not declare the list + an entity invalidation (C-4)", () => {
    expect(() => assertCatalogLaws([def({ invalidates: ["inbox:detail"] })])).toThrow(
      /must invalidate "inbox"/
    );
    expect(() => assertCatalogLaws([def({ invalidates: ["inbox", "inbox:count"] })])).toThrow(
      /must invalidate at least one entity key/
    );
  });

  it("throws InboxCatalogError, not a bare Error", () => {
    expect(() => assertCatalogLaws([def({ mutates: [] })])).toThrow(InboxCatalogError);
  });
});

describe("the shipped catalog", () => {
  it("declares the payer-link customer choice for connector clients", () => {
    const action = findInboxAction("recon.link_payer_and_rematch");
    expect(action?.connectorInputFields).toEqual([
      expect.objectContaining({
        name: "customerId",
        type: "string",
        maxLength: 60,
        selection: "suggested_customer",
        itemFallback: "customerId",
      }),
    ]);
    expect(action?.input.safeParse({ customerId: "customer-1" }).success).toBe(true);
  });

  it("keeps EVERY money action on the LOCAL lane (R7)", () => {
    // R6 shipped no money and no remote action at all. R7 ships both, and the
    // rule that replaces "there are none" is the one that actually matters: a
    // money effect must share a commit with its receipt, so `mutatesMoney` and
    // `effectClass: "remote"` may never appear on the same entry without a
    // compensating action — and today they never appear together at all.
    for (const action of INBOX_ACTIONS.filter((a) => a.mutatesMoney)) {
      expect(action.effectClass, action.id).toBe("local");
    }
    // Exactly ONE remote action exists, it is the dunning send, and it is not a
    // money action: what it writes is send history, not a dollar.
    const remote = INBOX_ACTIONS.filter((a) => a.effectClass === "remote");
    expect(remote.map((a) => a.id)).toEqual(["ar.send_dunning"]);
    expect(remote[0]?.mutatesMoney).toBe(false);
  });

  it("declares, for EVERY action, the card classes it may be offered on (R7)", () => {
    for (const action of INBOX_ACTIONS) {
      const kinds = action.appliesToKinds;
      expect(kinds === "*" || kinds.length > 0, action.id).toBe(true);
    }
    // The two universal hide-verbs are the ONLY wildcards. A money action with a
    // wildcard applicability would be offered on every card in the queue.
    const wildcards = INBOX_ACTIONS.filter((a) => a.appliesToKinds === "*");
    expect(wildcards.map((a) => a.id).sort()).toEqual([
      "item.dismiss",
      "item.snooze",
      "item.undismiss",
    ]);
    for (const action of wildcards) expect(action.mutatesMoney, action.id).toBe(false);
  });

  it("marks only judgement-free, local, non-remote actions bulk-eligible (D5)", () => {
    const bulk = INBOX_ACTIONS.filter((a) => a.bulkEligible);
    expect(bulk.map((a) => a.id)).toEqual(["recon.book_payment"]);
    for (const action of bulk) {
      // A batch cannot supply a per-card reason once, and it must never carry an
      // irreversible remote effect.
      expect(action.reasonField, action.id).toBeNull();
      expect(action.effectClass, action.id).toBe("local");
    }
  });

  it("declares, for EVERY action, the domain table its effect lands in", () => {
    for (const action of INBOX_ACTIONS) {
      expect(action.mutates.length, action.id).toBeGreaterThan(0);
      expect(action.mutates, action.id).not.toContain("InboxCommand");
    }
  });

  it("declares, for EVERY action, the list key plus an entity key (C-4)", () => {
    for (const action of INBOX_ACTIONS) {
      expect(action.invalidates, action.id).toContain(INBOX_LIST_INVALIDATION);
      expect(
        action.invalidates.some((k) => INBOX_ENTITY_INVALIDATIONS.includes(k)),
        `${action.id} declares no entity invalidation`
      ).toBe(true);
      for (const key of action.invalidates) {
        expect(INBOX_INVALIDATION_TARGETS, action.id).toContain(key);
      }
    }
  });

  it("carries the governed action catalog and resolves every action by id", () => {
    expect([...INBOX_ACTION_IDS].sort()).toEqual([
      "ar.mark_disputed",
      "ar.send_dunning",
      "item.dismiss",
      "item.snooze",
      "item.undismiss",
      "pipeline.acknowledge_alarm",
      "recon.book_over_pay",
      "recon.book_payment",
      "recon.book_short_pay",
      "recon.classify_not_billing",
      "recon.link_payer_and_rematch",
      "recon.retry_parse",
      "recon.retry_parse_sender",
      "verify.accept_parsed_value",
    ]);
    expect(findInboxAction("item.snooze")?.label).toBe("Snooze");
    expect(findInboxAction("nope")).toBeNull();
  });

  it("takes NO money amount from the caller on ANY money action (C-2 + C-5)", () => {
    // The strongest form of "the server recomputes everything": not one money
    // action's schema will PARSE an amount, so there is no code path from a
    // request body to a cents value in the ledger.
    for (const action of INBOX_ACTIONS.filter((a) => a.mutatesMoney)) {
      for (const field of ["amountCents", "paidAmountCents", "grossRateCents", "cents", "amount"]) {
        expect(
          action.input.safeParse({ [field]: 12_345 }).success,
          `${action.id} accepted a caller-supplied ${field}`
        ).toBe(false);
      }
    }
  });

  it("REQUIRES a written reason before money is written off or credited", () => {
    const shortPay = findInboxAction("recon.book_short_pay");
    expect(shortPay?.reasonField).toBe("writeOffReason");
    expect(shortPay?.input.safeParse({}).success).toBe(false);
    expect(shortPay?.input.safeParse({ writeOffReason: "fee" }).success).toBe(false); // too short
    expect(shortPay?.input.safeParse({ writeOffReason: "quickpay fee, agreed" }).success).toBe(true);
    const overPay = findInboxAction("recon.book_over_pay");
    expect(overPay?.reasonField).toBe("creditNote");
    expect(overPay?.input.safeParse({}).success).toBe(false);
  });

  it("REQUIRES a reviewable reason before evidence can be classified as not Billing", () => {
    expect(classifyNotBillingArgsSchema.safeParse({}).success).toBe(false);
    expect(classifyNotBillingArgsSchema.safeParse({ reason: "junk" }).success).toBe(false);
    expect(
      classifyNotBillingArgsSchema.safeParse({ reason: "personal bank loan notice" }).success
    ).toBe(true);
    expect(
      classifyNotBillingArgsSchema.safeParse({
        reason: "personal bank loan notice",
        amountCents: 100_000,
      }).success
    ).toBe(false);
  });

  it("never lets a suppression run from Suppressed, and only lets undismiss run from it", () => {
    expect(findInboxAction("item.snooze")?.fromStates).not.toContain("Suppressed");
    expect(findInboxAction("item.dismiss")?.fromStates).not.toContain("Suppressed");
    expect(findInboxAction("item.undismiss")?.fromStates).toEqual(["Suppressed"]);
  });

  it("REQUIRES a reason and a bounded window on a snooze (C-2: in the schema, not the UI)", () => {
    expect(snoozeArgsSchema.safeParse({ hours: 4 }).success).toBe(false);
    expect(snoozeArgsSchema.safeParse({ reason: "ok", hours: 4 }).success).toBe(false); // < 4 chars
    expect(snoozeArgsSchema.safeParse({ reason: "waiting on the broker", hours: 0 }).success).toBe(false);
    expect(
      snoozeArgsSchema.safeParse({ reason: "waiting on the broker", hours: 24 * 31 }).success
    ).toBe(false);
    expect(
      snoozeArgsSchema.safeParse({ reason: "waiting on the broker", hours: 4, extra: 1 }).success
    ).toBe(false); // strict
    expect(snoozeArgsSchema.safeParse({ reason: "waiting on the broker", hours: 4 }).success).toBe(true);
  });

  it("fixes the pipeline acknowledgement window on the SERVER (the caller cannot lengthen it)", () => {
    expect(PIPELINE_ACK_WINDOW_HOURS).toBe(4);
    const ack = findInboxAction("pipeline.acknowledge_alarm");
    expect(ack).not.toBeNull();
    // The args schema has no duration field at all — a caller cannot even ask.
    expect(ack?.input.safeParse({ note: "checked the poller", hours: 999 }).success).toBe(false);
    expect(ack?.input.safeParse({ note: "checked the poller" }).success).toBe(true);
  });

  it("DERIVES the route's coarse role gate from the catalog (never a literal)", () => {
    const expected = [...new Set(INBOX_ACTIONS.flatMap((a) => a.requiredRoles))].sort();
    expect([...INBOX_ACTION_ROLES].sort()).toEqual(expected);
    // Today that is owner+admin. The assertion above is the one that survives a
    // future accountant-scoped action; this one documents today's answer.
    expect([...INBOX_ACTION_ROLES].sort()).toEqual(["admin", "owner"]);
    // Every role in the union can actually run something, and every action is
    // reachable by at least one role the route admits.
    for (const action of INBOX_ACTIONS) {
      expect(
        action.requiredRoles.some((r) => INBOX_ACTION_ROLES.includes(r)),
        action.id
      ).toBe(true);
    }
  });

  it("scopes the idempotency key by item, action AND version", () => {
    const action = findInboxAction("item.snooze");
    expect(action).not.toBeNull();
    expect(inboxIdempotencyScope("item1", action as InboxActionDefinition)).toBe(
      "item1:item.snooze:v1"
    );
    expect(inboxIdempotencyScope("item2", action as InboxActionDefinition)).not.toBe(
      inboxIdempotencyScope("item1", action as InboxActionDefinition)
    );
  });
});
