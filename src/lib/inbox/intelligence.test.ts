import { beforeEach, describe, expect, it, vi } from "vitest";
import type { InboxIntelligenceContext } from "./intelligence-policy";

const mocks = vi.hoisted(() => ({
  openRouterStructuredJson: vi.fn(),
  isOpenRouterDocumentConfigured: vi.fn(() => true),
  withOrg: vi.fn(),
  captureError: vi.fn(),
}));

vi.mock("@/lib/ai/openrouter", () => ({
  OPENROUTER_DOCUMENT_MODEL: "google/gemini-3-flash-preview",
  openRouterStructuredJson: mocks.openRouterStructuredJson,
  isOpenRouterDocumentConfigured: mocks.isOpenRouterDocumentConfigured,
}));
vi.mock("@/lib/with-org", () => ({ withOrg: mocks.withOrg }));
vi.mock("@/lib/observe", () => ({ captureError: mocks.captureError }));

import {
  judgeInboxContext,
  persistInboxJudgment,
  structuredSignalsFromProposedArgs,
} from "./intelligence";

function context(): InboxIntelligenceContext {
  return {
    itemId: "private-item-id",
    version: 3,
    sourceFingerprint: "private-fingerprint",
    proposalHash: "private-proposal-hash",
    kind: "recon_mark_paid",
    sourceAgent: "recon",
    state: "Open",
    priorityTier: "Now",
    exposureCents: 900_00,
    exposureBasis: "evidence",
    ageDays: 1,
    reopenedCount: 0,
    blocked: false,
    businessDueInDays: null,
    slaDueInDays: 0,
    signals: { outcome: "exact", signal_ref: "matched" },
    sourceKinds: ["billing", "email"],
    candidateActions: [
      { id: "recon.book_payment", label: "Mark paid", mutatesMoney: true },
    ],
  };
}

beforeEach(() => {
  mocks.openRouterStructuredJson.mockReset();
  mocks.isOpenRouterDocumentConfigured.mockReset();
  mocks.isOpenRouterDocumentConfigured.mockReturnValue(true);
  mocks.withOrg.mockReset();
  mocks.captureError.mockReset();
});

describe("structured inbox intelligence boundary", () => {
  it("keeps whitelisted facts and excludes raw payer, reference, subject, and prose", () => {
    expect(
      structuredSignalsFromProposedArgs({
        outcome: "exact",
        evidenceAmountCents: 900_00,
        grossRateCents: 123_45,
        currentGrossCents: 234_56,
        docGrossCents: 345_67,
        statementTotalCents: 456_78,
        actionType: "private-action-type",
        checkType: "private-check-type",
        parsedKind: "private-kind",
        level: "private-level",
        claimedRef: "PRIVATE-REF",
        payerLabel: "Private Payer",
        subject: "Private subject",
        reason: "Private prose",
        signals: {
          ref: "matched",
          payer: "matched",
          amount: "exact",
          privateSignal: "PRIVATE-SIGNAL",
        },
      })
    ).toEqual({
      outcome: "exact",
      signal_ref: "matched",
      signal_payer: "matched",
      signal_amount: "exact",
    });
  });

  it("sends only structured model facts and post-validates the recommendation", async () => {
    mocks.openRouterStructuredJson.mockResolvedValue({
      ok: true,
      data: {
        attention: "act_now",
        summary: "Confirm and post the exact match.",
        whyNow: "All three matching signals agree and exposure is present.",
        recommendedActionId: "recon.book_payment",
        confidence: "high",
      },
    });

    await expect(judgeInboxContext(context())).resolves.toEqual({
      status: "completed",
      judgment: {
        attention: "act_now",
        summary: "Confirm and post the exact match.",
        whyNow: "All three matching signals agree and exposure is present.",
        recommendedActionId: "recon.book_payment",
        confidence: "high",
      },
    });
    const request = mocks.openRouterStructuredJson.mock.calls[0]?.[0] as {
      userText: string;
      timeoutMs: number;
      schemaName: string;
    };
    expect(JSON.parse(request.userText.replace("CARD_FACTS\n", ""))).toEqual({
      state: "Open",
      priorityTier: "Now",
      exposureCents: 900_00,
      ageDays: 1,
      businessDueInDays: null,
      slaDueInDays: 0,
      signals: { outcome: "exact", signal_ref: "matched" },
      sourceKinds: ["billing", "email"],
      candidateActionIds: ["recon.book_payment"],
    });
    expect(request.timeoutMs).toBeLessThanOrEqual(8_000);
    expect(request.schemaName).toBe("haulspan_inbox_card_judgment");
  });

  it("fails soft when the provider is unavailable", async () => {
    mocks.openRouterStructuredJson.mockResolvedValue({ ok: false, reason: "timeout" });
    await expect(judgeInboxContext(context())).resolves.toEqual({ status: "failed" });
  });
});

describe("inbox intelligence CAS persistence", () => {
  it("merges advisory output without changing action authority and pins the exact facts", async () => {
    const findFirst = vi.fn().mockResolvedValue({
      proposedArgs: { existingFact: "kept", aiSuggestion: { candidate: "load-1" } },
    });
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    const tx = { inboxItem: { findFirst, updateMany } };
    mocks.withOrg.mockImplementation(
      (_orgId: string, fn: (client: typeof tx) => Promise<unknown>) => fn(tx)
    );

    const now = new Date("2026-08-19T12:00:00.000Z");
    await expect(
      persistInboxJudgment(
        "org1",
        context(),
        {
          attention: "act_now",
          summary: "Confirm the exact match.",
          whyNow: "All structured signals agree.",
          recommendedActionId: "recon.book_payment",
          confidence: "high",
        },
        now
      )
    ).resolves.toBe(true);

    expect(updateMany).toHaveBeenCalledTimes(1);
    const call = updateMany.mock.calls[0]?.[0] as {
      where: Record<string, unknown>;
      data: Record<string, unknown> & { proposedArgs: Record<string, unknown> };
    };
    expect(call.where).toMatchObject({
      id: "private-item-id",
      version: 3,
      sourceFingerprint: "private-fingerprint",
      proposalHash: "private-proposal-hash",
    });
    expect(call.data).not.toHaveProperty("state");
    expect(call.data).not.toHaveProperty("priorityRank");
    expect(call.data).not.toHaveProperty("exposureCents");
    expect(call.data.proposedArgs).toMatchObject({
      existingFact: "kept",
      aiSuggestion: { candidate: "load-1" },
      aiJudgment: {
        forVersion: 3,
        forFingerprint: "private-fingerprint",
        forProposalHash: "private-proposal-hash",
      },
    });
  });
});
