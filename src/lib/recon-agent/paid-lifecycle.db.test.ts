import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { withOrg } from "@/lib/with-org";
import { bookConfirmedPaymentTx } from "@/lib/payments/book-confirmed-payment";
import { postReversal } from "@/lib/payments/post-payment";
import { sweepEvidence } from "./run";
import { RECON_SOURCE_AGENT } from "./constants";
import { computeMatches } from "./match-boundary";
import { settlePaidReconCards } from "./settled-cards";
import * as criticalAudit from "@/lib/audit-critical";
import { listInboxItems } from "@/lib/inbox/read";
import {
  HAS_DB, ORG_ID, USER_ID, USER_EMAIL, NOW,
  openFixture, closeFixture, seedReconWorld, evidenceRow, financialsRow, paymentRows,
  itemRow, type SeededReconWorld,
} from "@/lib/inbox/actions/handlers/recon-money.db.fixture";

const actor = { orgId: ORG_ID, userId: USER_ID, email: USER_EMAIL, role: "owner" };

function cardsFor(evidenceId: string) {
  return withOrg(ORG_ID, (tx) => tx.inboxItem.findMany({
    where: { orgId: ORG_ID, sourceAgent: RECON_SOURCE_AGENT, sourceId: evidenceId },
  }));
}

function auditPay(world: SeededReconWorld, amountCents = world.grossCents) {
  return withOrg(ORG_ID, (tx) => bookConfirmedPaymentTx(tx, ORG_ID, actor, {
    requestId: `audit-paid-${world.evidenceId}`, financialsId: world.financialsId,
    amountCents, paidDate: NOW, paymentReference: world.loadNumber,
    onlyIfUnpaid: true, verifiedAgainst: { source: "synthetic audit regression" },
  }));
}

function reverse(world: SeededReconWorld, paymentId: string) {
  return withOrg(ORG_ID, (tx) => postReversal(tx, ORG_ID, {
    financialsId: world.financialsId, method: "unknown",
    reversesPaymentId: paymentId, voidReason: "Synthetic reversal regression",
    actorKind: "user", postedByUserId: USER_ID, postedByEmail: USER_EMAIL,
  }));
}

describe.skipIf(!HAS_DB)("payment Decisions follow the canonical ledger", () => {
  beforeAll(openFixture);
  afterAll(closeFixture);

  it("retires the audit-paid amount-unverified suggestion, preserves evidence, and reopens after reversal", async () => {
    const world = await seedReconWorld({
      grossCents: 120_000, receivedCents: 120_000,
      rawExtract: { amountUnverified: true }, kind: "recon_ambiguous",
    });
    await sweepEvidence(ORG_ID, [world.evidenceId]);
    expect((await cardsFor(world.evidenceId)).filter((c) => c.state === "Open")).toHaveLength(1);

    const booked = await auditPay(world);
    expect(await financialsRow(world.financialsId)).toMatchObject({
      invoiceStatus: "Paid", paidAmountCents: 120_000, writeOffCents: 0,
    });
    const beforePayments = await paymentRows(world.financialsId);
    await sweepEvidence(ORG_ID, [world.evidenceId]);
    const cards = await cardsFor(world.evidenceId);
    expect(cards.filter((c) => c.state !== "Resolved")).toHaveLength(0);
    expect(cards.some((c) => c.outcomeCode === "invoice_paid_elsewhere")).toBe(true);
    expect(await evidenceRow(world.evidenceId)).toMatchObject({
      status: "held", rawExtract: { amountUnverified: true },
    });
    expect(await paymentRows(world.financialsId)).toEqual(beforePayments);
    expect((await sweepEvidence(ORG_ID, [world.evidenceId])).created).toBe(0);
    const open = await listInboxItems({ orgId: ORG_ID, now: new Date() });
    expect(open.totalCount).toBe(0);

    await reverse(world, booked.paymentId);
    await sweepEvidence(ORG_ID, [world.evidenceId]);
    expect((await cardsFor(world.evidenceId)).filter((c) => c.state === "Open")).toHaveLength(1);
  });

  it("also retires verified duplicate evidence without consuming it", async () => {
    const world = await seedReconWorld();
    await sweepEvidence(ORG_ID, [world.evidenceId]);
    await auditPay(world);
    await sweepEvidence(ORG_ID, [world.evidenceId]);
    expect((await cardsFor(world.evidenceId)).filter((c) => c.state !== "Resolved")).toHaveLength(0);
    expect((await evidenceRow(world.evidenceId)).status).toBe("held");
  });

  it("does not retire a partial payment or a separate document finding", async () => {
    const world = await seedReconWorld({ rawExtract: { amountUnverified: true } });
    await auditPay(world, world.grossCents / 2);
    await sweepEvidence(ORG_ID, [world.evidenceId]);
    expect((await cardsFor(world.evidenceId)).filter((c) => c.state === "Open")).toHaveLength(1);

    const paid = await seedReconWorld();
    const documentCardId = `document-${paid.itemId}`;
    await withOrg(ORG_ID, (tx) => tx.inboxItem.create({ data: {
      id: documentCardId, orgId: ORG_ID, sourceAgent: "verify", sourceType: "financials",
      threadId: `v1:${ORG_ID}:item:${documentCardId}`, graphKey: "verifyGraph",
      graphVersion: "0.0.0-inert", sourceChannel: "agent",
      sourceId: paid.financialsId, kind: "verify_gross_mismatch", entityType: "Financials",
      entityId: paid.financialsId, financialsId: paid.financialsId,
      sourceFingerprint: "qa-document-finding", reasonCode: "Rate confirmation needs review",
      proposedBy: "rule",
      priorityTier: "Review", priorityRank: 3000, priorityAt: new Date(),
    } }));
    await auditPay(paid);
    await sweepEvidence(ORG_ID, [paid.evidenceId]);
    expect((await itemRow(documentCardId)).state).toBe("Open");
  });

  it("preserves a Processing command's card", async () => {
    const world = await seedReconWorld({ state: "Processing" });
    await auditPay(world);
    await sweepEvidence(ORG_ID, [world.evidenceId]);
    expect((await itemRow(world.itemId)).state).toBe("Processing");
    expect((await cardsFor(world.evidenceId)).filter((c) => c.state !== "Resolved")).toHaveLength(1);
  });

  it("rechecks a paid snapshot after reversal and isolates the tenant", async () => {
    const world = await seedReconWorld();
    const booked = await auditPay(world);
    const snapshot = await computeMatches(ORG_ID, [world.evidenceId]);
    expect(snapshot[0].invoiceSettled).toBe(true);
    expect(await settlePaidReconCards(`${ORG_ID}other`, snapshot, new Date())).toBe(0);
    expect((await itemRow(world.itemId)).state).toBe("Open");
    await reverse(world, booked.paymentId);
    expect(await settlePaidReconCards(ORG_ID, snapshot, new Date())).toBe(0);
    expect((await itemRow(world.itemId)).state).toBe("Open");
  });

  it("rolls back the close if its critical audit cannot be written", async () => {
    const world = await seedReconWorld();
    await auditPay(world);
    const snapshot = await computeMatches(ORG_ID, [world.evidenceId]);
    const audit = vi.spyOn(criticalAudit, "logActionCritical").mockRejectedValueOnce(new Error("audit unavailable"));
    try {
      await expect(settlePaidReconCards(ORG_ID, snapshot, new Date())).rejects.toThrow("audit unavailable");
    } finally {
      audit.mockRestore();
    }
    expect((await itemRow(world.itemId)).state).toBe("Open");
    expect(await settlePaidReconCards(ORG_ID, snapshot, new Date())).toBe(1);
  });
});
