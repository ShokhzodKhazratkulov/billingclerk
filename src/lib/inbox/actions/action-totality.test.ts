import { describe, it, expect } from "vitest";
import { INBOX_ITEM_KINDS, INBOX_KIND_WILDCARD, type InboxItemKind } from "../contract";
import { INBOX_ACTIONS, inboxActionAppliesToKind, type InboxActionDefinition } from "./catalog";
import { INBOX_KIND_TIER } from "../producers";

/**
 * ACTION TOTALITY — a card class nobody can act on is a BUILD FAILURE.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * THE FAILURE THIS GUARD EXISTS TO KILL
 * ────────────────────────────────────────────────────────────────────────────
 * The queue this program replaces reached 88 cards and lost the owner's trust,
 * and the audit of that queue found the reason: most of them were
 * FAKE-ACTIONABLE. They rendered. They ranked. They carried a confident dollar
 * figure. And the only thing a human could do with one was hide it — 71 of the
 * 87 were archive-only, and 5 of 5 AR cards were "fake-actionable" in the
 * audit's own words. Nothing in the codebase said so; you found out by clicking.
 *
 * So this test asks the question the code could not answer before R7: **for
 * every kind of card this system can produce, is there an action that does
 * something to the WORLD?** Not "is there a button" — `item.snooze` is a button
 * and it changes nothing outside the spine. The test therefore requires an
 * action that is BOTH:
 *
 *   · SPECIFIC — `appliesToKinds` names this kind, rather than the `"*"` wildcard
 *     the two universal hide-verbs carry. A wildcard action satisfies every kind
 *     by construction and would make this whole assertion vacuous.
 *   · EFFECTIVE — `mutates` names at least one table that is not `InboxItem`.
 *     Writing the spine is remembering a decision; writing `Financials` /
 *     `PaymentEvidence` / `ArFollowUp` / `DunningEvent` is making one. Contract
 *     §0's cutover check is the same distinction: "any action whose only durable
 *     trace is `InboxCommand` blocks the cutover".
 *
 * ────────────────────────────────────────────────────────────────────────────
 * THE ALLOWLIST IS A RATCHET, and it is the `check-loc.mjs` pattern verbatim
 * ────────────────────────────────────────────────────────────────────────────
 * Some kinds legitimately have no effective action YET. Failing the build on all
 * of them today would force either a rushed action or a deleted test. So, exactly
 * like the LOC ceiling:
 *
 *   · a kind NOT in the allowlist and with no effective action FAILS — that is a
 *     brand-new fake-actionable card class, caught the moment it is declared;
 *   · an allowlisted kind may be paid off freely;
 *   · **a kind that GAINS an effective action must have its entry REMOVED**, and
 *     the test fails until it is. The ratchet only ever tightens, so a class
 *     that earned an action cannot quietly lose it again unnoticed — which is
 *     the exact regression an unmaintained allowlist would hide.
 *
 * Every entry carries WHY, in a sentence a reviewer can argue with.
 */

/** SHRINK-ONLY. See the header: an entry removed is never re-added, and a kind
 *  that gains an effective action must lose its entry in the same commit. */
const NO_EFFECTIVE_ACTION_YET: Readonly<Record<string, string>> = {
  // ── recon ────────────────────────────────────────────────────────────────
  recon_already_paid:
    "Reference enrichment (writing the payer's remittance ref onto an already-Paid invoice) " +
    "is a real effective action and it exists in recon-agent/decide.ts. It is not wrapped in " +
    "R7 because it is the only booking-adjacent verb that touches a row already in a terminal " +
    "money state, and it deserves its own review rather than a ride on the batch that ships " +
    "three new bookings.",

  // ── verify ───────────────────────────────────────────────────────────────
  verify_no_doc:
    "The finding is 'no source document is on file'. The effective action is UPLOADING one, " +
    "which is a file-transfer flow, not a queue decision — the queue's honest job here is to " +
    "point at the load.",
  verify_post_doc_drift:
    "The finding is 'someone edited the money AFTER the document was attached'. There is no " +
    "single correct value to write: the edit may be right and the document stale. Accepting " +
    "either side needs a human who knows which, and inventing an action that picks one would " +
    "be exactly the silent money mutation D4 refuses to allow.",
  verify_vin_mismatch:
    "Writing the document's VIN onto the Load is an identity correction, not money. It belongs " +
    "with the load-edit surface's own validation (the exactly-17 VIN rule and the canonical " +
    "Order Vehicle rows), and R7 is a money slice.",
  verify_route_mismatch:
    "Same as vin-mismatch: origin/destination is identity, and correcting it from the queue " +
    "without the load form's own lane validation would be a worse edit than the one it fixes.",
  verify_parse_unconfirmed:
    "The finding is 'we could not confirm the parsed value against the document's own text'. " +
    "There is nothing to accept — the whole point is that the value is ungrounded.",

  // ── ar ───────────────────────────────────────────────────────────────────
  // `ar_reply_triage` IS NOT LISTED, and it was — for about ten minutes. The
  // ratchet's second assertion caught the entry as stale on its first run,
  // because `ar.mark_disputed` names that kind and writes `ArFollowUp`. That is
  // the guard working on its author before it ever ran on anybody else.

  // ── watch ────────────────────────────────────────────────────────────────
  pipeline_alarm:
    "A drought means INTAKE is broken. There is no database write that fixes a dead poller — " +
    "the honest action is acknowledging that a human looked, which pipeline.acknowledge_alarm " +
    "does, and it deliberately writes only the spine. This entry is expected to be PERMANENT: " +
    "an 'effective' pipeline action would be a button claiming to repair infrastructure.",
};

/** SPECIFIC + EFFECTIVE — the two halves the header explains. */
function effectiveActionsFor(kind: InboxItemKind): InboxActionDefinition[] {
  return INBOX_ACTIONS.filter(
    (def) =>
      def.appliesToKinds !== INBOX_KIND_WILDCARD &&
      inboxActionAppliesToKind(def, kind) &&
      def.mutates.some((table) => table !== "InboxItem")
  );
}

describe("inbox action totality — no fake-actionable card class", () => {
  it("gives every declared item kind an effective action, or an allowlisted reason", () => {
    const offenders = INBOX_ITEM_KINDS.filter(
      (kind) =>
        effectiveActionsFor(kind).length === 0 &&
        !Object.prototype.hasOwnProperty.call(NO_EFFECTIVE_ACTION_YET, kind)
    );
    expect(
      offenders,
      `these item kinds render, rank and count but nothing can be DONE about them:\n` +
        offenders.map((k) => `  - ${k}`).join("\n") +
        `\nEither register an action whose appliesToKinds names the kind and whose mutates ` +
        `includes a table other than "InboxItem", or add it to NO_EFFECTIVE_ACTION_YET with ` +
        `a written reason.`
    ).toEqual([]);
  });

  it("RATCHETS: an allowlisted kind that gained an effective action must lose its entry", () => {
    const paidOff = Object.keys(NO_EFFECTIVE_ACTION_YET).filter(
      (kind) =>
        (INBOX_ITEM_KINDS as readonly string[]).includes(kind) &&
        effectiveActionsFor(kind as InboxItemKind).length > 0
    );
    expect(
      paidOff,
      `these kinds now HAVE an effective action, so their NO_EFFECTIVE_ACTION_YET entries are ` +
        `stale and must be deleted (the ratchet only tightens — a stale entry would let the ` +
        `action be removed again without CI noticing):\n` +
        paidOff.map((k) => `  - ${k}`).join("\n")
    ).toEqual([]);
  });

  it("REFUSES an allowlist entry for a kind that does not exist", () => {
    // A typo'd entry silently exempts nothing and hides a real offender under a
    // name that never appears in `INBOX_ITEM_KINDS`.
    const unknown = Object.keys(NO_EFFECTIVE_ACTION_YET).filter(
      (kind) => !(INBOX_ITEM_KINDS as readonly string[]).includes(kind)
    );
    expect(unknown, `allowlist entries for kinds nothing produces: ${unknown.join(", ")}`).toEqual(
      []
    );
  });

  it("requires every allowlist entry to carry a real written reason", () => {
    for (const [kind, reason] of Object.entries(NO_EFFECTIVE_ACTION_YET)) {
      // A one-word reason ("TODO", "later") is an entry nobody can review. The
      // floor is deliberately high enough that it cannot be satisfied by a
      // placeholder.
      expect(reason.length, `${kind}'s allowlist reason is too short to be reviewable`).toBeGreaterThan(60);
    }
  });

  it("keeps the wildcard OUT of the kind vocabulary", () => {
    // `"*"` is something an ACTION declares, never something an item carries. If
    // it leaked into `INBOX_ITEM_KINDS`, `effectiveActionsFor` would be asked
    // whether a wildcard kind has an action and every assertion above would go
    // soft in a way nothing else would notice.
    expect(INBOX_ITEM_KINDS as readonly string[]).not.toContain(INBOX_KIND_WILDCARD);
  });

  /**
   * R11 — THE ALLOWLIST IS NOW LIVE, NOT HYPOTHETICAL.
   *
   * Before the flip the allowlist was a promise about card classes nothing was
   * producing yet. R11 turns on the five producers, so every kind on it is a
   * card the owner will actually see tomorrow morning. That changes what the
   * entries have to justify: not "there is no action YET" but "a human looking
   * at this card has somewhere to go that is not the hide button".
   *
   * Each surviving entry is re-argued below against that harder bar, and the
   * argument is the same in every case: **the effective action exists, it is
   * just not a QUEUE decision.** A missing document is a file upload; a VIN or
   * lane correction is the load form's own validated edit; a drought is
   * infrastructure. Inventing a queue button for any of them would be worse
   * than the honest pointer the card already is — and for `verify_post_doc_drift`
   * it would be the silent money mutation D4 refuses outright.
   *
   * `recon_already_paid` is the one entry that is a genuine debt rather than a
   * category error, and it is named as such: reference enrichment IS a queue
   * decision, it touches a row already in a terminal money state, and it is
   * queued for its own review rather than riding this release.
   */
  it("R11: every allowlisted kind is one a producer CAN mint — no dead entries", () => {
    // A kind on the allowlist that no producer can produce would be an excuse
    // for a card class that does not exist, quietly widening the exemption.
    const unmintable = Object.keys(NO_EFFECTIVE_ACTION_YET).filter(
      (kind) => !Object.prototype.hasOwnProperty.call(INBOX_KIND_TIER, kind)
    );
    expect(
      unmintable,
      `these kinds are exempted but no producer can mint them: ${unmintable.join(", ")}`
    ).toEqual([]);
  });

  it("R11: every MONEY-BOOKING kind a producer mints has an effective action — zero exemptions", () => {
    // The tightening that matters. A card whose subject is money that has
    // ARRIVED and is waiting on a decision may not be on the allowlist at all:
    // those are the cards the owner opens the queue for, and a hide button is
    // not an answer to "this payment landed, what now?".
    //
    // Kept deliberately narrow and NAMED rather than derived from the tier
    // table, so widening it is a visible edit rather than a side effect of
    // re-tiering a card.
    const MONEY_ARRIVED_KINDS: readonly InboxItemKind[] = [
      "recon_mark_paid",
      "recon_short_pay",
      "recon_over_pay",
      "recon_ambiguous",
      "recon_unmatched",
      "verify_gross_mismatch",
      "ar_dunning_draft",
      "ar_reply_triage",
    ];
    for (const kind of MONEY_ARRIVED_KINDS) {
      expect(
        Object.prototype.hasOwnProperty.call(NO_EFFECTIVE_ACTION_YET, kind),
        `${kind} is a card about money in flight and MUST NOT be allowlisted`
      ).toBe(false);
      expect(
        effectiveActionsFor(kind).map((d) => d.id),
        `${kind} renders, ranks and carries a dollar figure with nothing to do about it`
      ).not.toEqual([]);
    }
  });

  it("proves the guard BITES: a kind with only wildcard or spine-only actions fails it", () => {
    // The falsification, in-test: `pipeline_alarm` is covered ONLY by
    // `pipeline.acknowledge_alarm` (specific, but `mutates: ["InboxItem"]`) and
    // by the two wildcard hide-verbs. If `effectiveActionsFor` counted either
    // shape, this would be non-empty and the allowlist would be decorative.
    expect(effectiveActionsFor("pipeline_alarm")).toEqual([]);
    // …and a kind that genuinely has one is found.
    expect(effectiveActionsFor("recon_mark_paid").map((d) => d.id)).toContain(
      "recon.book_payment"
    );
  });
});
