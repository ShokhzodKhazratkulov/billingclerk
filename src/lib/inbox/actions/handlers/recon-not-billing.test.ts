import { describe, expect, it, vi } from "vitest";
import type { Prisma } from "@prisma/client";
import type { InboxItemRow } from "../../command-rows";
import { EVIDENCE_STATUS } from "@/lib/recon-agent/constants";
import {
  classifyNotBillingHandler,
  classifyNotBillingPrecondition,
} from "./recon-not-billing";

const NOW = new Date("2026-08-19T12:00:00.000Z");

function item(over: Partial<InboxItemRow> = {}): InboxItemRow {
  return {
    id: "item-1",
    orgId: "org-1",
    threadId: "thread-1",
    graphKey: "decide",
    graphVersion: "1",
    sourceType: "payment-evidence",
    sourceId: "evidence-1",
    sourceAgent: "recon",
    kind: "recon_unmatched",
    reasonCode: "unmatched",
    entityType: "PaymentEvidence",
    entityId: "evidence-1",
    customerId: null,
    loadId: null,
    financialsId: null,
    evidenceId: "evidence-1",
    proposedActionKey: null,
    proposedArgs: null,
    exposureCents: 100_000,
    exposureBand: 0,
    exposureBasis: "evidence",
    state: "Open",
    executionState: "Idle",
    blockedReason: null,
    suppressedUntil: null,
    suppressReason: null,
    sendLeaseExpiresAt: null,
    firstSeenAt: NOW,
    sourceFingerprint: `v1:${"a".repeat(64)}`,
    version: 1,
    ...over,
  };
}

function evidence(over: Record<string, unknown> = {}) {
  return {
    id: "evidence-1",
    status: EVIDENCE_STATUS.unmatched,
    payerLabel: "Bank of America Loan 07.05",
    claimedRef: "",
    normalizedRef: "",
    amountCents: 100_000,
    evidenceDate: null,
    matchedFinancialsId: null,
    rawExtract: null,
    ...over,
  };
}

function txFixture(options: {
  inbox?: InboxItemRow | null;
  evidence?: ReturnType<typeof evidence> | null;
  updated?: number;
} = {}) {
  const inboxFindFirst = vi.fn().mockResolvedValue(options.inbox ?? item());
  const evidenceFindFirst = vi.fn().mockResolvedValue(
    options.evidence === undefined ? evidence() : options.evidence
  );
  const evidenceUpdateMany = vi.fn().mockResolvedValue({ count: options.updated ?? 1 });
  const auditCreate = vi.fn().mockResolvedValue({ id: "audit-1" });
  const tx = {
    inboxItem: { findFirst: inboxFindFirst },
    paymentEvidence: {
      findFirst: evidenceFindFirst,
      updateMany: evidenceUpdateMany,
    },
    auditLog: { create: auditCreate },
  } as unknown as Prisma.TransactionClient;
  return { tx, inboxFindFirst, evidenceFindFirst, evidenceUpdateMany, auditCreate };
}

describe("recon.classify_not_billing", () => {
  it("is available only while evidence is unmatched and has no invoice match", async () => {
    const fresh = txFixture();
    await expect(classifyNotBillingPrecondition(fresh.tx, "org-1", item())).resolves.toMatchObject({
      outcome: "fresh",
    });

    const matched = txFixture({ evidence: evidence({ matchedFinancialsId: "fin-1" }) });
    await expect(
      classifyNotBillingPrecondition(matched.tx, "org-1", item())
    ).resolves.toMatchObject({ outcome: "stale", reason: expect.stringMatching(/points to an invoice/) });

    const consumed = txFixture({ evidence: evidence({ status: EVIDENCE_STATUS.consumed }) });
    await expect(
      classifyNotBillingPrecondition(consumed.tx, "org-1", item())
    ).resolves.toMatchObject({ outcome: "stale", reason: expect.stringMatching(/consumed/) });
  });

  it("writes only the guarded evidence classification and retains the human reason", async () => {
    const fixture = txFixture();
    const result = await classifyNotBillingHandler.execute({
      tx: fixture.tx,
      orgId: "org-1",
      item: item(),
      args: { reason: "personal bank loan notice" },
      actor: {
        orgId: "org-1",
        userId: "user-1",
        email: "owner@example.com",
        role: "owner",
        channel: "web",
        clientId: null,
        grantId: null,
      },
      commandId: "command-1",
      now: NOW,
    });

    expect(fixture.evidenceUpdateMany).toHaveBeenCalledWith({
      where: {
        orgId: "org-1",
        id: "evidence-1",
        status: EVIDENCE_STATUS.unmatched,
        matchedFinancialsId: null,
      },
      data: { status: EVIDENCE_STATUS.notBilling },
    });
    expect(result).toEqual({
      effectRef: "evidence-1",
      summary: {
        evidenceId: "evidence-1",
        status: EVIDENCE_STATUS.notBilling,
        classificationReason: "personal bank loan notice",
      },
    });
    expect(fixture.auditCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: "inbox.recon.classified_not_billing",
        entityType: "PaymentEvidence",
        entityId: "evidence-1",
        changes: JSON.stringify({
          before: { status: EVIDENCE_STATUS.unmatched, matchedFinancialsId: null },
          after: {
            status: EVIDENCE_STATUS.notBilling,
            matchedFinancialsId: null,
            reason: "personal bank loan notice",
          },
        }),
      }),
    });
  });

  it("refuses to report an effect when the guarded evidence update loses its race", async () => {
    const fixture = txFixture({ updated: 0 });
    await expect(
      classifyNotBillingHandler.execute({
        tx: fixture.tx,
        orgId: "org-1",
        item: item(),
        args: { reason: "personal bank loan notice" },
        actor: {
          orgId: "org-1",
          userId: "user-1",
          email: "owner@example.com",
          role: "owner",
          channel: "web",
          clientId: null,
          grantId: null,
        },
        commandId: "command-1",
        now: NOW,
      })
    ).rejects.toThrow(/affected 0 rows/);
  });

  it("resolves the card only after committed evidence reads back as not Billing", async () => {
    const confirmed = txFixture({
      evidence: evidence({ status: EVIDENCE_STATUS.notBilling }),
    });
    await expect(
      classifyNotBillingHandler.observe(confirmed.tx, "org-1", item(), {
        commandId: "command-1",
        effectRef: "evidence-1",
        summary: {
          evidenceId: "evidence-1",
          status: EVIDENCE_STATUS.notBilling,
          classificationReason: "personal bank loan notice",
        },
      })
    ).resolves.toMatchObject({
      changed: true,
      itemState: "Resolved",
      outcomeCode: "classified_not_billing",
    });

    const contradicted = txFixture({ evidence: evidence() });
    await expect(
      classifyNotBillingHandler.observe(contradicted.tx, "org-1", item(), {
        commandId: "command-1",
        effectRef: "evidence-1",
        summary: {
          evidenceId: "evidence-1",
          status: EVIDENCE_STATUS.notBilling,
          classificationReason: "personal bank loan notice",
        },
      })
    ).resolves.toMatchObject({
      changed: false,
      outcomeCode: "not_billing_not_observed",
    });
  });
});
