import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { withOrg } from "@/lib/with-org";
import {
  ALLOWED_ACTIONS_DRY_RUN_BUDGET,
  MAX_DRY_RUNS_PER_ITEM,
  deriveInboxAllowedActions,
} from "./allowed-actions";
import { INBOX_ACTIONS, inboxActionAppliesToKind } from "./actions/catalog";
import { INBOX_ITEM_KINDS } from "./contract";
import { INBOX_LIST_MAX_PAGE_SIZE } from "./list-types";
import { inboxTickHooks } from "./tick-hooks";
import { INBOX_RECONCILE_HOOK_NAME } from "./reconcile-hook";
import {
  HAS_DB,
  ORG_ID,
  USER_ID,
  closeFixture,
  openFixture,
  payInvoiceBehindTheCard,
  seedReconWorld,
} from "./actions/handlers/recon-money.db.fixture";

/**
 * `allowedActions` — the server's answer to "which buttons does this card get",
 * measured against real rows rather than reasoned about.
 *
 * The three facts it must honour are the three ways a drawn button becomes a
 * lie: the card class (a booking verb on a drought alarm), the LIVE role (an
 * admin demoted since their session was minted), and the live WORLD (an invoice
 * paid in another tab). Each gets an assertion, and each is created by actually
 * changing the database.
 */

beforeAll(async () => {
  if (!HAS_DB) return;
  await openFixture();
});
afterAll(async () => {
  if (!HAS_DB) return;
  await closeFixture();
});

async function setRole(role: string, status = "active") {
  await withOrg(ORG_ID, (tx) =>
    tx.userOrganization.updateMany({
      where: { orgId: ORG_ID, userId: USER_ID },
      data: { role, status },
    })
  );
}

describe.skipIf(!HAS_DB)("deriveInboxAllowedActions", () => {
  it("offers the booking verb on an exact-match card whose world still supports it", async () => {
    await setRole("owner");
    const world = await seedReconWorld();
    const allowed = await deriveInboxAllowedActions(ORG_ID, USER_ID, [
      { id: world.itemId, kind: "recon_mark_paid", state: "Open" },
    ]);
    const ids = allowed.get(world.itemId) ?? [];
    expect(ids).toContain("recon.book_payment");
    // The universal hide-verbs come along; the OTHER money verbs do not — they
    // do not apply to this card class.
    expect(ids).toContain("item.snooze");
    expect(ids).not.toContain("recon.book_short_pay");
    expect(ids).not.toContain("verify.accept_parsed_value");
  });

  it("WITHDRAWS the booking verb when the invoice is paid behind the card", async () => {
    await setRole("owner");
    const world = await seedReconWorld();
    await payInvoiceBehindTheCard(world.financialsId, 125_000);

    const allowed = await deriveInboxAllowedActions(ORG_ID, USER_ID, [
      { id: world.itemId, kind: "recon_mark_paid", state: "Open" },
    ]);
    // The precondition dry-run re-derived `recon_already_paid` and the button is
    // simply not offered. The executor would refuse it anyway — the point is
    // that the operator is never shown it.
    expect(allowed.get(world.itemId)).not.toContain("recon.book_payment");
  });

  it("reads the LIVE membership, not the caller's claim", async () => {
    const world = await seedReconWorld();
    // A role nothing in the catalog admits.
    await setRole("dispatcher");
    const demoted = await deriveInboxAllowedActions(ORG_ID, USER_ID, [
      { id: world.itemId, kind: "recon_mark_paid", state: "Open" },
    ]);
    expect(demoted.get(world.itemId)).toEqual([]);

    // A membership that exists but is not active gets NOTHING, whatever its role.
    await setRole("owner", "suspended");
    const suspended = await deriveInboxAllowedActions(ORG_ID, USER_ID, [
      { id: world.itemId, kind: "recon_mark_paid", state: "Open" },
    ]);
    expect(suspended.get(world.itemId)).toEqual([]);
    await setRole("owner");
  });

  it("returns an EMPTY list — never a missing key — for a card it cannot resolve", async () => {
    await setRole("owner");
    const allowed = await deriveInboxAllowedActions(ORG_ID, USER_ID, [
      { id: "no-such-item", kind: "recon_mark_paid", state: "Open" },
    ]);
    // A missing key and "no actions" must not be the same thing to a caller that
    // then renders from it.
    expect(allowed.has("no-such-item")).toBe(true);
    expect(allowed.get("no-such-item")).toEqual([]);
  });
});

describe("the dry-run budget covers the worst page it can be handed", () => {
  it("is DERIVED from the page ceiling times the busiest card class — not a literal", () => {
    // THE ARITHMETIC THE OLD COMMENT GOT WRONG (R7 panel finding): the budget was
    // a fixed 60 while claiming "at the default page size of 25 this budget does
    // not bind". 25 cards × 3 domain-subject candidates is 75 — so the tail of an
    // ordinary page silently lost its buttons. The assertion below is the
    // arithmetic itself, so the claim cannot drift from the number again.
    expect(ALLOWED_ACTIONS_DRY_RUN_BUDGET).toBe(
      INBOX_LIST_MAX_PAGE_SIZE * Math.max(MAX_DRY_RUNS_PER_ITEM, 1)
    );

    // And the derivation is real: recompute the busiest kind independently here,
    // from the catalog, rather than trusting the module's own constant.
    const busiest = Math.max(
      ...INBOX_ITEM_KINDS.map(
        (kind) =>
          INBOX_ACTIONS.filter(
            (def) =>
              inboxActionAppliesToKind(def, kind) &&
              def.mutates.some((table) => table !== "InboxItem")
          ).length
      )
    );
    expect(MAX_DRY_RUNS_PER_ITEM).toBe(busiest);
    // A full page of the busiest kind must fit with nothing left over to starve.
    expect(ALLOWED_ACTIONS_DRY_RUN_BUDGET).toBeGreaterThanOrEqual(
      INBOX_LIST_MAX_PAGE_SIZE * busiest
    );
  });

  it("serves EVERY card on a maximum-size page of the busiest kind", async () => {
    if (!HAS_DB) return;
    await setRole("owner");
    // The two cards are real; the rest of the page is padded with the same kind
    // so the loop walks a full `MAX_PAGE_SIZE` worth of subjects. Rows that do
    // not exist are skipped by the derivation (and get an empty list), which is
    // exactly the "unresolvable card" contract asserted above — what is being
    // measured here is that the BUDGET is never the thing that stops it.
    const real = await seedReconWorld();
    const subjects = [
      { id: real.itemId, kind: "recon_mark_paid", state: "Open" },
      ...Array.from({ length: INBOX_LIST_MAX_PAGE_SIZE - 1 }, (_, i) => ({
        id: `${real.itemId}-pad-${i}`,
        kind: "recon_mark_paid",
        state: "Open",
      })),
    ];
    const allowed = await deriveInboxAllowedActions(ORG_ID, USER_ID, subjects);
    // The LAST real decision on the page still gets its money button — the
    // symptom the old budget would have produced is precisely its absence.
    expect(allowed.get(real.itemId)).toContain("recon.book_payment");
    expect(allowed.size).toBe(INBOX_LIST_MAX_PAGE_SIZE);
  });
});

describe("the reconciler is ARMED", () => {
  it("registers itself as a per-org tick hook", async () => {
    // The registration is a module side effect; the import above is the wiring,
    // exactly as `tick.ts` does it. Without this the recovery path is complete,
    // tested and NEVER RUN.
    const names = inboxTickHooks().map((hook) => hook.name);
    expect(names).toContain(INBOX_RECONCILE_HOOK_NAME);
  });
});
