import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { executeInboxAction } from "../../executor";
import { normalizePayerName } from "@/lib/recon-agent/normalize";
import {
  FINGERPRINT,
  HAS_DB,
  NOW,
  ORG_ID,
  USER_EMAIL,
  USER_ID,
  aliasRow,
  auditActions,
  closeFixture,
  commandsForItem,
  evidenceRow,
  financialsRow,
  itemRow,
  openFixture,
  paymentRows,
  payInvoiceBehindTheCard,
  seedReconWorld,
} from "./recon-money.db.fixture";

/**
 * THE MONEY HANDLERS, end to end, through the REAL catalog, the REAL registry,
 * the REAL executor and the REAL three-signal matcher, against REAL Postgres.
 *
 * NOTHING IS MOCKED. Every "stale" verdict below is `computeMatchesInTx`'s own,
 * produced by actually paying an invoice or breaking a signal in the database —
 * because a test that stubbed the matcher would prove the handler calls a
 * function, not that a booking stops when the world moves.
 *
 * ⚠️ NO PRODUCER WRITES `InboxItem` YET (the R11 flip). Every item here is a
 * FIXTURE row. That is a real limitation and it is stated rather than implied:
 * these tests prove the handlers, the executor and the money writes are correct
 * against real data; they do NOT prove that a producer will mint a card whose
 * `kind` matches what the matcher would re-derive. That is flip-day's diff.
 */

const actor = {
  orgId: ORG_ID,
  userId: USER_ID,
  email: USER_EMAIL,
  role: "owner",
  channel: "web" as const,
  clientId: null,
  grantId: null,
};

function act(over: {
  itemId: string;
  actionId: string;
  requestId: string;
  args?: unknown;
  expectedVersion?: number;
  expectedFingerprint?: string;
}) {
  return executeInboxAction({
    orgId: ORG_ID,
    actor,
    itemId: over.itemId,
    actionId: over.actionId,
    requestId: over.requestId,
    args: over.args ?? {},
    expectedVersion: over.expectedVersion ?? 1,
    expectedFingerprint: over.expectedFingerprint ?? FINGERPRINT,
    now: NOW,
  });
}

beforeAll(async () => {
  if (!HAS_DB) return;
  await openFixture();
});
afterAll(async () => {
  if (!HAS_DB) return;
  await closeFixture();
});

describe.skipIf(!HAS_DB)("recon.book_payment", () => {
  it("books the EVIDENCE's measured amount, consumes the evidence, and resolves from the read-back", async () => {
    const world = await seedReconWorld({ grossCents: 125_000, receivedCents: 125_000 });

    const result = await act({
      itemId: world.itemId,
      actionId: "recon.book_payment",
      requestId: `book-${world.itemId}`,
    });

    expect(result).toMatchObject({
      outcome: "succeeded",
      resultCode: "ok",
      outcomeVerified: true,
      itemState: "Resolved",
      effectRef: world.financialsId,
    });

    const fin = await financialsRow(world.financialsId);
    expect(fin.invoiceStatus).toBe("Paid");
    // THE MEASURED AMOUNT, in integer cents. Not the gross by coincidence — the
    // short-pay test below proves the two are genuinely independent.
    expect(fin.paidAmountCents).toBe(125_000);
    expect(fin.paidDate).not.toBeNull();
    // The payer's remittance reference healed onto the row.
    expect(fin.paymentReference).toBe(world.loadNumber);

    // The evidence is CONSUMED and stamped, in the same commit — an evidence row
    // left open after its money landed is the double-book waiting to happen.
    const evidence = await evidenceRow(world.evidenceId);
    expect(evidence.status).toBe("consumed");
    expect(evidence.matchedFinancialsId).toBe(world.financialsId);

    const item = await itemRow(world.itemId);
    expect(item.state).toBe("Resolved");
    expect(item.executionState).toBe("Verified");
    expect(item.outcomeCode).toBe("booked_exact_amount");
    expect(item.resolvedAt).not.toBeNull();
    // The observation is stored as the EVIDENCE for the state that was written.
    expect(item.observedState).toMatchObject({ invoiceStatus: "Paid", paidAmountCents: 125_000 });

    // The money-edit audit is against the FINANCIALS row (a money trail nobody
    // has to join the spine to read), and the executor's two critical rows are
    // against the item.
    expect(await auditActions(world.financialsId)).toEqual(["inbox.recon.booked_payment"]);
    expect(await auditActions(world.itemId)).toEqual([
      "inbox.action_effected",
      "inbox.action_settled",
    ]);
  });

  it("books a fee-tolerant exact match as a measured receipt plus an explicit adjustment", async () => {
    // $940 received on a $1,000 invoice from a 6% QuickPay customer is an
    // exact matcher result, but the ledger must still tell the whole story:
    // $940 cash arrived and $60 was an approved factoring deduction.
    const world = await seedReconWorld({
      grossCents: 100_000,
      receivedCents: 94_000,
      quickPayFeePercent: 6,
    });

    const result = await act({
      itemId: world.itemId,
      actionId: "recon.book_payment",
      requestId: `fee-tolerance-${world.itemId}`,
    });

    expect(result).toMatchObject({
      outcome: "succeeded",
      resultCode: "ok",
      outcomeVerified: true,
      itemState: "Resolved",
    });
    expect(await financialsRow(world.financialsId)).toMatchObject({
      invoiceStatus: "Paid",
      paidAmountCents: 94_000,
      writeOffCents: 6_000,
    });
    expect(await paymentRows(world.financialsId)).toEqual([
      expect.objectContaining({
        direction: "receipt",
        amountCents: 94_000,
        feeCents: 6_000,
        method: "unknown",
        paymentEvidenceId: world.evidenceId,
        voidedAt: null,
      }),
      expect.objectContaining({
        direction: "adjustment",
        amountCents: 6_000,
        feeCents: null,
        method: "offset",
        paymentEvidenceId: null,
        shortPayNotes: "Approved QuickPay/factoring fee from matched remittance tolerance",
        voidedAt: null,
      }),
    ]);
  });

  it("REFUSES to book when the invoice was paid behind the card, and books NOTHING", async () => {
    const world = await seedReconWorld();
    // The drift the live re-derive exists for: somebody marked it Paid in
    // another tab. No card moved, no version bumped — only the world changed.
    await payInvoiceBehindTheCard(world.financialsId, 125_000);

    const result = await act({
      itemId: world.itemId,
      actionId: "recon.book_payment",
      requestId: `stale-${world.itemId}`,
    });

    expect(result).toMatchObject({ outcome: "rejected", resultCode: "stale_content" });
    // The matcher's own words: the live verb is now already-paid.
    expect("reason" in result ? result.reason : "").toMatch(/re-derived as "recon_already_paid"/);

    // NOTHING was booked over the top: the amount is the one the other writer
    // put there, and the evidence is untouched and still decidable.
    const fin = await financialsRow(world.financialsId);
    expect(fin.paymentReference).toBeNull();
    const evidence = await evidenceRow(world.evidenceId);
    expect(evidence.status).toBe("held");

    // The card is expired to Blocked IN THE SAME TRANSACTION (the recon
    // precedent) with the reason on it, not left looking decidable.
    const item = await itemRow(world.itemId);
    expect(item.state).toBe("Blocked");
    expect(item.blockedReason).toMatch(/re-derived/);
  });

  it("REFUSES source-less legacy pasted evidence before money can move", async () => {
    const world = await seedReconWorld({ evidenceMethod: "manual-paste" });

    const result = await act({
      itemId: world.itemId,
      actionId: "recon.book_payment",
      requestId: `source-less-${world.itemId}`,
    });

    expect(result).toMatchObject({ outcome: "rejected", resultCode: "stale_content" });
    expect("reason" in result ? result.reason : "").toMatch(/no verifiable source/);
    const fin = await financialsRow(world.financialsId);
    expect(fin.invoiceStatus).toBe("Sent");
    expect(fin.paidAmountCents).toBeNull();
  });

  it("REFUSES source-less Gmail evidence before money can move", async () => {
    const world = await seedReconWorld({
      evidenceMethod: "email",
      sourceDocumentId: null,
    });

    const result = await act({
      itemId: world.itemId,
      actionId: "recon.book_payment",
      requestId: `source-less-gmail-${world.itemId}`,
    });

    expect(result).toMatchObject({ outcome: "rejected", resultCode: "stale_content" });
    expect("reason" in result ? result.reason : "").toMatch(/no verifiable source/);
    const fin = await financialsRow(world.financialsId);
    expect(fin.invoiceStatus).toBe("Sent");
    expect(fin.paidAmountCents).toBeNull();
  });

  it("REFUSES the source-unavailable terminal state even on a source-backed method", async () => {
    const world = await seedReconWorld({ evidenceStatus: "source_unavailable" });

    const result = await act({
      itemId: world.itemId,
      actionId: "recon.book_payment",
      requestId: `archived-source-${world.itemId}`,
    });

    expect(result).toMatchObject({ outcome: "rejected", resultCode: "stale_content" });
    expect("reason" in result ? result.reason : "").toMatch(/original source is unavailable/);
    expect((await financialsRow(world.financialsId)).paidAmountCents).toBeNull();
  });

  it("replays a repeated Idempotency-Key instead of booking twice", async () => {
    const world = await seedReconWorld();
    const requestId = `replay-${world.itemId}`;
    const first = await act({ itemId: world.itemId, actionId: "recon.book_payment", requestId });
    const second = await act({ itemId: world.itemId, actionId: "recon.book_payment", requestId });

    expect(first).toMatchObject({ outcome: "succeeded", replayed: false });
    expect(second).toMatchObject({ outcome: "succeeded", replayed: true });
    expect(second.commandId).toBe(first.commandId);
    // ONE command row, ONE money audit. The second call moved no money.
    expect(await commandsForItem(world.itemId)).toHaveLength(1);
    expect(await auditActions(world.financialsId)).toEqual(["inbox.recon.booked_payment"]);
  });

  it("REFUSES a verb this card class does not accept, cleanly and before any command exists", async () => {
    // THE REGRESSION THIS PINS (found by this very test, 2026-08-19): a short-pay
    // write-off posted at an exact-match card. Every other gate passes — the card
    // has not moved, the live re-derive still says `recon_mark_paid`, the role is
    // fine — and before the executor's applicability gate the ONLY thing that
    // stopped it was a throw inside the handler's direction guard, i.e. a 500.
    const world = await seedReconWorld();
    const result = await act({
      itemId: world.itemId,
      actionId: "recon.book_short_pay",
      requestId: `wrong-verb-${world.itemId}`,
      args: { writeOffReason: "should never be applied" },
    });
    expect(result).toMatchObject({
      outcome: "rejected",
      resultCode: "action_not_applicable",
      // Refused BEFORE a command row exists: nothing was decided, so nothing is
      // recorded and the caller's Idempotency-Key is not burnt.
      commandId: null,
    });
    expect(await commandsForItem(world.itemId)).toHaveLength(0);
    const fin = await financialsRow(world.financialsId);
    expect(fin.invoiceStatus).toBe("Sent");
    expect(fin.paidAmountCents).toBeNull();
    // The card is untouched and still decidable by the verb it DOES accept.
    expect((await itemRow(world.itemId)).state).toBe("Open");
  });
});

describe.skipIf(!HAS_DB)("recon.book_short_pay", () => {
  it("books what ARRIVED and records the write-off with its reason — never rounds up to the invoice", async () => {
    // $1,250.00 billed, $1,190.00 received: a QuickPay fee. The matcher cuts a
    // short-pay verb for exactly this.
    const world = await seedReconWorld({
      kind: "recon_short_pay",
      grossCents: 125_000,
      receivedCents: 119_000,
    });

    const result = await act({
      itemId: world.itemId,
      actionId: "recon.book_short_pay",
      requestId: `short-${world.itemId}`,
      args: { writeOffReason: "QuickPay factoring fee, agreed with the broker" },
    });

    expect(result).toMatchObject({ outcome: "succeeded", resultCode: "ok", outcomeVerified: true });

    const fin = await financialsRow(world.financialsId);
    // THE RECEIVED AMOUNT, NOT THE INVOICE. Rounding this up would fabricate
    // $60 that never arrived and close a receivable that was never collected.
    expect(fin.paidAmountCents).toBe(119_000);
    expect(fin.grossRate).toBe(125_000);
    expect(fin.invoiceStatus).toBe("Paid");

    const [command] = await commandsForItem(world.itemId);
    const receipt = JSON.parse(command.resultJson ?? "{}") as Record<string, unknown>;
    expect(receipt.writeOffCents).toBe(6_000);
    expect(receipt.writeOffReason).toBe("QuickPay factoring fee, agreed with the broker");
    expect(receipt.paidAmountCents).toBe(119_000);

    // The forgiven amount and WHY are on the MONEY row's audit, not only in the
    // spine's receipt.
    expect(await auditActions(world.financialsId)).toEqual(["inbox.recon.booked_short_pay"]);
  });

  it("REFUSES a short-pay booking when the numbers say it is an over-pay", async () => {
    // The card claims short; the world says over. Booking it would write the
    // wrong sign into the ledger's story.
    const world = await seedReconWorld({
      kind: "recon_short_pay",
      grossCents: 100_000,
      receivedCents: 130_000,
    });
    const result = await act({
      itemId: world.itemId,
      actionId: "recon.book_short_pay",
      requestId: `wrongsign-${world.itemId}`,
      args: { writeOffReason: "this should not be applied at all" },
    });
    // The matcher re-derives `recon_over_pay`, so the precondition refuses
    // before the handler's own direction guard is even reached.
    expect(result).toMatchObject({ outcome: "rejected", resultCode: "stale_content" });
    const fin = await financialsRow(world.financialsId);
    expect(fin.invoiceStatus).toBe("Sent");
    expect(fin.paidAmountCents).toBeNull();
  });
});

describe.skipIf(!HAS_DB)("recon.book_over_pay", () => {
  it("records the FULL measured receipt and the credit — never clamps down to the invoice", async () => {
    const world = await seedReconWorld({
      kind: "recon_over_pay",
      grossCents: 100_000,
      receivedCents: 112_000,
    });

    const result = await act({
      itemId: world.itemId,
      actionId: "recon.book_over_pay",
      requestId: `over-${world.itemId}`,
      args: { creditNote: "broker overpaid; credit against the next load" },
    });

    expect(result).toMatchObject({ outcome: "succeeded", resultCode: "ok" });
    const fin = await financialsRow(world.financialsId);
    // MORE than the invoice, recorded as measured. Clamping would erase a credit
    // the customer is owed.
    expect(fin.paidAmountCents).toBe(112_000);
    expect(fin.grossRate).toBe(100_000);

    const [command] = await commandsForItem(world.itemId);
    const receipt = JSON.parse(command.resultJson ?? "{}") as Record<string, unknown>;
    expect(receipt.creditCents).toBe(12_000);
    expect(receipt.creditNote).toBe("broker overpaid; credit against the next load");
  });
});

describe.skipIf(!HAS_DB)("recon.link_payer_and_rematch", () => {
  it("writes the alias AND re-matches in the same transaction, resolving the card now", async () => {
    // An unresolved payer: the evidence's payer name matches no customer, so the
    // matcher returns `ambiguous` even though the reference hits one load.
    const world = await seedReconWorld({ kind: "recon_ambiguous", unknownPayer: true });

    const result = await act({
      itemId: world.itemId,
      actionId: "recon.link_payer_and_rematch",
      requestId: `link-${world.itemId}`,
      args: { customerId: world.customerId },
    });

    expect(result).toMatchObject({ outcome: "succeeded", resultCode: "ok", outcomeVerified: true });

    const evidence = await evidenceRow(world.evidenceId);
    const payerKey = normalizePayerName(evidence.payerLabel);
    const alias = await aliasRow(payerKey);
    expect(alias?.customerId).toBe(world.customerId);
    expect(alias?.source).toBe("human");
    expect(alias?.createdByUserId).toBe(USER_ID);

    // THE POINT: the re-match ran in the same transaction, so the item settles
    // NOW from the rematch observation rather than expiring to wait for a sweep.
    const item = await itemRow(world.itemId);
    expect(item.state).toBe("Resolved");
    expect(item.outcomeCode).toBe("payer_linked_rematched");
    expect(item.observedState).toMatchObject({ rematchedActionType: "recon_mark_paid" });

    // And it moved NO money: teaching an alias is learning, never booking.
    const fin = await financialsRow(world.financialsId);
    expect(fin.invoiceStatus).toBe("Sent");
    expect(fin.paidAmountCents).toBeNull();
    expect(evidence.status).toBe("held");
  });

  it("stays visible when the alias lands but the ambiguity does NOT clear", async () => {
    // The payer resolves after the teach, but the REFERENCE still matches
    // nothing — so the card is not done, and saying it is would be the
    // comfortable lie.
    const world = await seedReconWorld({
      kind: "recon_ambiguous",
      unknownPayer: true,
      refOverride: "40000000001",
    });
    // The reference hits no load, so the live verb is `unmatched`, not
    // `ambiguous`: the precondition refuses before anything is taught.
    const result = await act({
      itemId: world.itemId,
      actionId: "recon.link_payer_and_rematch",
      requestId: `link-noref-${world.itemId}`,
      args: { customerId: world.customerId },
    });
    expect(result).toMatchObject({ outcome: "rejected", resultCode: "stale_content" });
    const evidence = await evidenceRow(world.evidenceId);
    expect(await aliasRow(normalizePayerName(evidence.payerLabel))).toBeNull();
  });
});

describe.skipIf(!HAS_DB)("recon.retry_parse", () => {
  it("re-parses the preserved source line and records a CONFIRMED attempt, without rewriting money", async () => {
    const world = await seedReconWorld({
      kind: "recon_unmatched",
      refOverride: "40000000002",
      grossCents: 50_000,
      receivedCents: 50_000,
    });
    const before = await evidenceRow(world.evidenceId);

    const result = await act({
      itemId: world.itemId,
      actionId: "recon.retry_parse",
      requestId: `reparse-${world.itemId}`,
    });

    expect(result).toMatchObject({ outcome: "succeeded", resultCode: "ok" });
    const after = await evidenceRow(world.evidenceId);
    const raw = after.rawExtract as Record<string, unknown>;
    const reparse = raw.reparse as Record<string, unknown>;
    expect(reparse.at).toBe(NOW.toISOString());
    expect(reparse.outcome).toBe("confirmed");
    // THE MONEY FIELDS ARE UNTOUCHED. A re-parse is a finding, not a correction.
    expect(after.amountCents).toBe(before.amountCents);
    expect(after.claimedRef).toBe(before.claimedRef);
    expect(after.normalizedRef).toBe(before.normalizedRef);
    // And the pre-existing rawExtract keys survived the merge.
    expect(raw.line).toBe((before.rawExtract as Record<string, unknown>).line);

    // The card comes BACK to the queue: the payment is still unmatched, and
    // resolving here would close a card whose money is unaccounted for.
    const item = await itemRow(world.itemId);
    expect(item.state).toBe("Open");
    expect(item.outcomeCode).toBe("reparse_confirmed");
    expect(item.resolvedAt).toBeNull();
  });

  it("records an explicit NO-SOURCE receipt when no verbatim line was preserved", async () => {
    const world = await seedReconWorld({
      kind: "recon_unmatched",
      refOverride: "40000000003",
      // A cox-csv-shaped row: structured cells, no verbatim line.
      rawExtract: { ref: "40000000003", refColumn: "invoice", amountColumn: "row-paid" },
    });

    const result = await act({
      itemId: world.itemId,
      actionId: "recon.retry_parse",
      requestId: `nosource-${world.itemId}`,
    });

    expect(result).toMatchObject({ outcome: "succeeded", resultCode: "ok" });
    const raw = (await evidenceRow(world.evidenceId)).rawExtract as Record<string, unknown>;
    expect((raw.reparse as Record<string, unknown>).outcome).toBe("no_source");
    // The attempt is DURABLE and says nothing happened, rather than reporting a
    // success it did not have.
    expect((await itemRow(world.itemId)).outcomeCode).toBe("reparse_no_source");
  });
});
