import { describe, expect, it } from "vitest";
import {
  INBOX_INTELLIGENCE_PROMPT_VERSION,
  isCurrentInboxIntelligence,
  parseInboxIntelligence,
} from "./intelligence-contract";
import {
  intelligenceActionCandidates,
  validateInboxJudgment,
  type InboxIntelligenceContext,
} from "./intelligence-policy";

function context(overrides: Partial<InboxIntelligenceContext> = {}): InboxIntelligenceContext {
  return {
    itemId: "item-1",
    version: 2,
    sourceFingerprint: "v1:fingerprint",
    proposalHash: "proposal-hash",
    kind: "recon_mark_paid",
    sourceAgent: "recon",
    state: "Open",
    priorityTier: "Now",
    exposureCents: 125_00,
    exposureBasis: "evidence",
    ageDays: 2,
    reopenedCount: 0,
    blocked: false,
    businessDueInDays: null,
    slaDueInDays: null,
    signals: { outcome: "exact", signal_ref: "matched" },
    sourceKinds: ["billing", "email"],
    candidateActions: intelligenceActionCandidates("recon_mark_paid", "Open"),
    ...overrides,
  };
}

describe("inbox intelligence policy", () => {
  it("offers only catalog actions that apply to this kind and state", () => {
    const ids = intelligenceActionCandidates("recon_mark_paid", "Open").map((action) => action.id);
    expect(ids).toContain("recon.book_payment");
    expect(ids).toContain("item.snooze");
    expect(ids).not.toContain("ar.send_dunning");
    expect(intelligenceActionCandidates("recon_mark_paid", "Resolved")).toEqual([]);
  });

  it("sanitizes prose and drops an action outside the candidate set", () => {
    const result = validateInboxJudgment(
      {
        attention: "act_now",
        summary: "**Post** <script> now\n",
        whyNow: "The amount is ready.\u202E",
        recommendedActionId: "ar.send_dunning",
        confidence: "high",
      },
      context()
    );
    expect(result).toEqual({
      attention: "act_now",
      summary: "Post script now",
      whyNow: "The amount is ready.",
      recommendedActionId: null,
      confidence: "high",
    });
  });

  it("will not let a priced or urgent card be labeled passive watch", () => {
    expect(
      validateInboxJudgment(
        {
          attention: "watch",
          summary: "Wait for a later sweep.",
          whyNow: "No immediate action proposed.",
          recommendedActionId: null,
          confidence: "medium",
        },
        context()
      )?.attention
    ).toBe("review");
  });

  it("accepts a watch verdict only for an unpriced, non-urgent card", () => {
    expect(
      validateInboxJudgment(
        {
          attention: "watch",
          summary: "Wait for more evidence.",
          whyNow: "No trusted amount or due date exists.",
          recommendedActionId: null,
          confidence: "low",
        },
        context({ exposureCents: null, priorityTier: "Later" })
      )?.attention
    ).toBe("watch");
  });

  it("caps an untraceable card to low-confidence review with no recommended action", () => {
    expect(
      validateInboxJudgment(
        {
          attention: "act_now",
          summary: "Book the apparent payment.",
          whyNow: "The amount is large.",
          recommendedActionId: "recon.book_payment",
          confidence: "high",
        },
        context({ sourceKinds: [] })
      )
    ).toEqual({
      attention: "review",
      summary: "No verified source record is attached.",
      whyNow: "Open a verified Billing load, Gmail message, or document before taking action.",
      recommendedActionId: null,
      confidence: "low",
    });
  });
});

describe("persisted inbox intelligence contract", () => {
  const raw = {
    attention: "review",
    summary: "Confirm the payment match.",
    whyNow: "A payment amount and candidate invoice are present.",
    recommendedActionId: "recon.book_payment",
    confidence: "high",
    modelId: "google/gemini-3-flash-preview",
    promptVersion: INBOX_INTELLIGENCE_PROMPT_VERSION,
    generatedAt: "2026-08-19T12:00:00.000Z",
    forVersion: 2,
    forFingerprint: "v1:fingerprint",
    forProposalHash: "proposal-hash",
  };

  it("accepts only complete, bounded output", () => {
    expect(parseInboxIntelligence(raw)).toMatchObject({ attention: "review", confidence: "high" });
    expect(parseInboxIntelligence({ ...raw, summary: "" })).toBeNull();
    expect(parseInboxIntelligence({ ...raw, promptVersion: "old" })).toBeNull();
  });

  it("binds output to the card version, fingerprint, and proposal hash", () => {
    const parsed = parseInboxIntelligence(raw);
    expect(
      isCurrentInboxIntelligence(parsed, {
        version: 2,
        sourceFingerprint: "v1:fingerprint",
        proposalHash: "proposal-hash",
      })
    ).toBe(true);
    expect(
      isCurrentInboxIntelligence(parsed, {
        version: 3,
        sourceFingerprint: "v1:fingerprint",
        proposalHash: "proposal-hash",
      })
    ).toBe(false);
  });
});
