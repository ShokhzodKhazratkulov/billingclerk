import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * intake-drafts.ts — the SHARED persist+sweep seam (the text AND vision paths funnel through it).
 * This test isolates the seam's own behavior that ISN'T already covered by intake.test.ts (which
 * drives it via intakeEvidence): the applyAmountGuards TOGGLE that lets the VISION path skip the
 * verbatim guard (no source text) while the text path still grounds each amount.
 *
 *  - blobText SUPPLIED (text path): a draft whose amount is NOT in the text → amountUnverified.
 *  - blobText ABSENT (vision path): guard 1 is SKIPPED — a vision draft is NOT auto-flagged by the
 *    seam (its double-read flag, if any, is already on the draft; the seam preserves it).
 *  - guard 2 (line-sum) still runs regardless of blobText (a stated-total mis-map taints the blob).
 *
 * Seams: withOrg is a fake tx backing customer/paymentEvidence; sweepEvidence mocked.
 */
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));
const logAction = vi.hoisted(() =>
  vi.fn<(...args: unknown[]) => Promise<void>>(async () => {})
);
vi.mock("@/lib/audit", () => ({ logAction }));

const sweepEvidence = vi.fn();
vi.mock("@/lib/recon-agent/run", async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return { ...actual, sweepEvidence: (orgId: string, ids: string[]) => sweepEvidence(orgId, ids) };
});

interface EvidenceRow {
  id: string;
  amountCents: number | null;
  rawExtract: Record<string, unknown>;
}
let evidence: EvidenceRow[];
let idSeq: number;

const fakeTx = {
  customer: { findMany: async () => [{ id: "cust_manheim", name: "Manheim" }] },
  // Recall fix F3: payer resolution now overlays the learned-alias TABLE on the customer
  // names, so every path that resolves a payer reads this too. Empty here — these fixtures
  // exercise the direct-name path; the alias behaviour is pinned in run.test.ts.
  customerPayerAlias: { findMany: async () => [] },
  paymentEvidence: {
    findMany: async () => [],
    create: async ({ data }: { data: Record<string, unknown> }) => {
      const row: EvidenceRow = {
        id: `ev${idSeq++}`,
        amountCents: (data.amountCents as number | null) ?? null,
        rawExtract: (data.rawExtract as Record<string, unknown>) ?? {},
      };
      evidence.push(row);
      return { id: row.id, payerLabel: data.payerLabel, claimedRef: data.claimedRef, amountCents: row.amountCents };
    },
  },
  $executeRaw: async () => 0,
};

vi.mock("@/lib/with-org", () => ({
  withOrg: (_orgId: string, fn: (tx: unknown) => unknown) => fn(fakeTx),
}));

import { intakeDrafts, applyAmountGuards } from "./intake-drafts";
import { applyDatePlausibility, assessEvidenceDate } from "./date-plausibility";
import type { EvidenceDraft } from "./adapters/types";

function draft(over: Partial<EvidenceDraft> = {}): EvidenceDraft {
  return {
    payerLabel: "Manheim",
    claimedRef: "10575115856",
    amountCents: 120_000,
    evidenceDate: "2026-08-22",
    parsedBy: "llm-vision",
    rawExtract: {},
    ...over,
  };
}

beforeEach(() => {
  evidence = [];
  idSeq = 1;
  sweepEvidence.mockReset();
  sweepEvidence.mockResolvedValue({ results: [], created: 0, expired: 0 });
});

describe("applyAmountGuards — the blobText toggle (pure)", () => {
  it("TEXT path (blobText supplied): an amount NOT in the text → amountUnverified=true", () => {
    const out = applyAmountGuards([draft({ amountCents: 120_000 })], "paid $999.00 for the load");
    expect(out[0].rawExtract.amountUnverified).toBe(true);
  });

  it("TEXT path: an amount that IS in the text → untouched (no flag)", () => {
    const out = applyAmountGuards([draft({ amountCents: 120_000 })], "we paid $1,200.00 total");
    expect(out[0].rawExtract.amountUnverified).toBeUndefined();
  });

  it("VISION path (blobText absent): guard 1 is SKIPPED — the seam does NOT flag on grounding", () => {
    const out = applyAmountGuards([draft({ amountCents: 120_000 })], undefined);
    expect(out[0].rawExtract.amountUnverified).toBeUndefined();
  });

  it("VISION path: a draft ALREADY flagged (double-read disagreement) keeps its flag", () => {
    const out = applyAmountGuards([draft({ rawExtract: { amountUnverified: true, visionReads: 2 } })], undefined);
    expect(out[0].rawExtract.amountUnverified).toBe(true); // preserved
  });

  it("guard 2 (line-sum) runs regardless of blobText — a stated-total mis-map taints every row", () => {
    // Two lines summing to $1,700 but a stated total of $1,600 → the whole blob is tainted, even
    // with NO blobText (the vision path).
    const drafts = [
      draft({ claimedRef: "A", amountCents: 100_000, rawExtract: { statedTotalCents: 160_000 } }),
      draft({ claimedRef: "B", amountCents: 70_000, rawExtract: { statedTotalCents: 160_000 } }),
    ];
    const out = applyAmountGuards(drafts, undefined);
    expect(out.every((d) => d.rawExtract.amountUnverified === true)).toBe(true);
  });
});

describe("evidence date plausibility — collection-first triage", () => {
  const receivedAt = new Date("2026-08-19T12:00:00.000Z");

  it("keeps a normal payment day unchanged", () => {
    const source = draft({ evidenceDate: "2026-08-18" });
    expect(applyDatePlausibility([source], receivedAt)).toEqual([source]);
  });

  it("retains but stamps a two-year-old parse artifact for review", () => {
    const out = applyDatePlausibility(
      [draft({ evidenceDate: "2024-07-09", parsedBy: "llm-fallback" })],
      receivedAt
    );
    expect(out[0].evidenceDate).toBe("2024-07-09");
    expect(out[0].rawExtract.datePlausibility).toMatchObject({
      status: "implausible",
      reason: "too_old",
      extractedDate: "2024-07-09",
      receiptDate: "2026-08-19",
    });
  });

  it("flags a date more than seven days in the future", () => {
    expect(assessEvidenceDate("2026-08-27", receivedAt)).toMatchObject({
      status: "implausible",
      reason: "future",
    });
  });

  it("throws on an invalid receipt instant instead of silently classifying", () => {
    expect(() => assessEvidenceDate("2026-08-18", new Date("invalid"))).toThrow(/receivedAt/);
  });
});

describe("intakeDrafts — vision path persists WITHOUT auto-flagging on grounding", () => {
  it("inserts a clean vision draft (no blobText) with NO amountUnverified stamp added by the seam", async () => {
    const res = await intakeDrafts("org1", [draft()], { method: "email-attachment" });
    expect(res.parsed).toBe(1);
    expect(evidence).toHaveLength(1);
    expect(evidence[0].amountCents).toBe(120_000);
    expect(evidence[0].rawExtract.amountUnverified).toBeUndefined(); // seam didn't add a flag
  });

  it("preserves a vision draft's PRE-EXISTING amountUnverified flag through insert", async () => {
    await intakeDrafts("org1", [draft({ rawExtract: { amountUnverified: true, visionReads: 1 } })], {
      method: "email-attachment",
    });
    expect(evidence[0].rawExtract.amountUnverified).toBe(true);
  });

  it("writes a content-free human receipt in the SAME evidence transaction", async () => {
    const actor = { orgId: "org1", userId: "u1", email: "admin@example.com", role: "admin" };
    await intakeDrafts("org1", [draft({ claimedRef: "SECRET-REF-123" })], {
      method: "manual-paste",
      blobText: "Manheim SECRET-REF-123 paid $1,200.00",
      audit: {
        actor,
        route: "POST /api/recon-agent/evidence",
        ip: "203.0.113.7",
        userAgent: "vitest",
      },
    });
    expect(logAction).toHaveBeenCalledWith(
      actor,
      expect.objectContaining({
        action: "reconEvidence.intake",
        entityType: "PaymentEvidence",
        route: "POST /api/recon-agent/evidence",
      }),
      fakeTx
    );
    const auditPayload = JSON.stringify(logAction.mock.calls[0]?.[1]);
    expect(auditPayload).not.toContain("SECRET-REF-123");
    expect(auditPayload).not.toContain("Manheim");
    expect(auditPayload).not.toContain("120000");
  });
});

describe("intakeDrafts — PR-8 rawExtractForce (the OCR cap, merged LAST, unclobberable)", () => {
  it("force stamps amountUnverified=true + ocrModel onto an inserted row (normal draft)", async () => {
    const res = await intakeDrafts("org1", [draft()], {
      method: "email-attachment",
      rawExtractStamp: { emailAuth: { downgrade: false } },
      rawExtractForce: { amountUnverified: true, ocrModel: "mistral-ocr-4-0" },
    });
    expect(res.parsed).toBe(1);
    expect(evidence[0].rawExtract.amountUnverified).toBe(true);
    expect(evidence[0].rawExtract.ocrModel).toBe("mistral-ocr-4-0");
    expect(evidence[0].rawExtract.emailAuth).toEqual({ downgrade: false }); // PR-7 stamp intact
  });

  it("UNCLOBBERABLE (skeptic A1): a rogue draft-side amountUnverified:false LOSES to the force", async () => {
    // With draft-keys-win semantics (rawExtractStamp), a future extractor emitting
    // amountUnverified:false would silently un-cap OCR money. The force merges LAST and wins.
    await intakeDrafts("org1", [draft({ rawExtract: { amountUnverified: false } })], {
      method: "email-attachment",
      rawExtractForce: { amountUnverified: true, ocrModel: "mistral-ocr-4-0" },
    });
    expect(evidence[0].rawExtract.amountUnverified).toBe(true); // force won — the row stays capped
  });

  it("PR-7 semantics UNCHANGED: without a force, a draft's own key still wins over rawExtractStamp", async () => {
    await intakeDrafts("org1", [draft({ rawExtract: { statedTotalCents: 120_000 } })], {
      method: "email-attachment",
      rawExtractStamp: { statedTotalCents: 999, emailAuth: { downgrade: false } },
    });
    expect(evidence[0].rawExtract.statedTotalCents).toBe(120_000); // draft key won (stamp semantics)
  });
});
