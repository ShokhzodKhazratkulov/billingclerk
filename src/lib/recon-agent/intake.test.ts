import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * intake.ts — the paste → dedupe → resolve → insert → sweep pipeline. Pins:
 *  - in-paste duplicate (same ref+amount+date twice) → second dropped (roadmap L11)
 *  - existing-row duplicate (re-paste) → dropped (idempotency)
 *  - the LLM fallback fires ONLY when every adapter returned []
 *  - money stays integer cents; a NULL amount is stored as NULL (never 0, C-5)
 *
 * Seams: dispatchAdapters + extractWithLlm are mocked to return controlled drafts;
 * withOrg is a fake tx backing customer/paymentEvidence; sweepEvidence is mocked (its
 * own behavior is covered by run.test.ts) so this test isolates the intake logic.
 */
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));

const dispatchAdapters = vi.fn();
const extractWithLlm = vi.fn();
vi.mock("@/lib/recon-agent/adapters", () => ({ dispatchAdapters: (t: string) => dispatchAdapters(t) }));
vi.mock("@/lib/recon-agent/llm-extract", () => ({
  extractWithLlm: (t: string) => extractWithLlm(t),
  LLM_PARSED_BY: "llm-fallback",
}));

const sweepEvidence = vi.fn();
vi.mock("@/lib/recon-agent/run", async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return {
    ...actual,
    sweepEvidence: (orgId: string, ids: string[]) => sweepEvidence(orgId, ids),
  };
});

interface EvidenceRow {
  id: string;
  orgId: string;
  normalizedRef: string;
  amountCents: number | null;
  evidenceDate: Date | null;
  method: string;
  sourceDocumentId: string | null;
  /** The stored rawExtract JSON — captured so the PR-3 guard test can assert the
   *  amountUnverified stamp landed (or did NOT land, for a verified row). */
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
    findMany: async ({ where }: { where: { orgId: string; normalizedRef: { in: string[] } } }) =>
      evidence
        .filter((e) => e.orgId === where.orgId && where.normalizedRef.in.includes(e.normalizedRef))
        .map((e) => ({ normalizedRef: e.normalizedRef, amountCents: e.amountCents, evidenceDate: e.evidenceDate })),
    create: async ({ data }: { data: Record<string, unknown> }) => {
      const row: EvidenceRow = {
        id: `ev${idSeq++}`,
        orgId: data.orgId as string,
        normalizedRef: data.normalizedRef as string,
        amountCents: (data.amountCents as number | null) ?? null,
        evidenceDate: (data.evidenceDate as Date | null) ?? null,
        method: data.method as string,
        sourceDocumentId: (data.sourceDocumentId as string | null) ?? null,
        rawExtract: (data.rawExtract as Record<string, unknown>) ?? {},
      };
      // Enforce the PaymentEvidence_identity_unique backstop (orgId, normalizedRef,
      // amountCents, evidenceDate) with NULLS NOT DISTINCT so the P2002 → savepoint path is
      // exercised: a create colliding with an already-stored identity throws like the DB.
      const dupe = evidence.some(
        (e) =>
          e.orgId === row.orgId &&
          e.normalizedRef === row.normalizedRef &&
          e.amountCents === row.amountCents &&
          sameDay(e.evidenceDate, row.evidenceDate)
      );
      if (dupe) {
        const err = new Error("duplicate key value violates unique constraint") as Error & {
          code: string;
        };
        err.code = "P2002";
        throw err;
      }
      evidence.push(row);
      return {
        id: row.id,
        payerLabel: data.payerLabel,
        claimedRef: data.claimedRef,
        amountCents: row.amountCents,
      };
    },
  },
  // SAVEPOINT / ROLLBACK TO SAVEPOINT are no-ops in the fake tx (single logical scope).
  $executeRaw: async () => 0,
};

/** date-equality for the identity-unique enforcement (NULL == NULL, else same instant). */
function sameDay(a: Date | null, b: Date | null): boolean {
  if (a == null || b == null) return a === b;
  return a.getTime() === b.getTime();
}

vi.mock("@/lib/with-org", () => ({
  withOrg: (_orgId: string, fn: (tx: unknown) => unknown) => fn(fakeTx),
}));

import { intakeEvidence } from "./intake";

function draft(over: Partial<Record<string, unknown>> = {}) {
  return {
    payerLabel: "Manheim",
    claimedRef: "10575115856",
    amountCents: 100_000,
    evidenceDate: "2026-08-22",
    parsedBy: "adapter:cox-csv",
    rawExtract: {},
    ...over,
  };
}

beforeEach(() => {
  evidence = [];
  idSeq = 1;
  dispatchAdapters.mockReset();
  extractWithLlm.mockReset();
  sweepEvidence.mockReset();
  sweepEvidence.mockResolvedValue({ results: [], created: 0, expired: 0 });
});

describe("intakeEvidence", () => {
  it("inserts one row per unique draft and does not call the LLM when adapters matched", async () => {
    dispatchAdapters.mockReturnValue([draft()]);
    const res = await intakeEvidence("org1", "some csv");
    expect(res.parsed).toBe(1);
    expect(res.usedLlmFallback).toBe(false);
    expect(extractWithLlm).not.toHaveBeenCalled();
    expect(evidence[0].amountCents).toBe(100_000);
  });

  it("drops an IN-PASTE duplicate (same ref+amount+date pasted twice — roadmap L11)", async () => {
    dispatchAdapters.mockReturnValue([draft(), draft()]);
    const res = await intakeEvidence("org1", "csv with a dup row");
    expect(res.parsed).toBe(1);
    expect(res.deduped).toBe(1);
    expect(evidence).toHaveLength(1);
  });

  it("drops an EXISTING-row duplicate on re-paste (idempotency)", async () => {
    dispatchAdapters.mockReturnValue([draft()]);
    await intakeEvidence("org1", "csv");
    const again = await intakeEvidence("org1", "same csv");
    expect(again.parsed).toBe(0);
    expect(again.deduped).toBe(1);
    expect(evidence).toHaveLength(1);
  });

  it("a CONCURRENT fire's insert (P2002 from the identity-unique) is caught → deduped, NOT thrown", async () => {
    // The double-fetch race: our findMany pre-check misses (the sibling's insert is
    // uncommitted to us), but the sibling committed the SAME identity tuple first, so our
    // create hits PaymentEvidence_identity_unique → P2002. The savepoint swallows it as a
    // duplicate; ONE row survives, no double-booking, and intakeEvidence does NOT throw.
    dispatchAdapters.mockReturnValue([draft()]);
    // First intake commits the sibling row (the concurrent fire that won the race), using
    // the SAME normalizeRef path so the stored identity tuple matches exactly.
    await intakeEvidence("org1", "csv");
    expect(evidence).toHaveLength(1);
    // Second intake for the SAME line: make our pre-check MISS the sibling once (simulate
    // READ COMMITTED not seeing the concurrent insert), so we reach create → P2002.
    const findManySpy = vi.spyOn(fakeTx.paymentEvidence, "findMany").mockResolvedValueOnce([]);
    const res = await intakeEvidence("org1", "csv");
    findManySpy.mockRestore();
    expect(res.parsed).toBe(0); // our insert lost the race → nothing new inserted
    expect(res.deduped).toBe(1); // counted as a duplicate, not an error
    expect(evidence).toHaveLength(1); // still the ONE sibling row — no double-book
  });

  it("falls to the LLM ONLY when every adapter returned []", async () => {
    dispatchAdapters.mockReturnValue([]);
    extractWithLlm.mockResolvedValue({
      status: "completed",
      drafts: [draft({ parsedBy: "llm-fallback" })],
    });
    const res = await intakeEvidence("org1", "an unseen format");
    expect(res.usedLlmFallback).toBe(true);
    expect(extractWithLlm).toHaveBeenCalledOnce();
    expect(res.parsed).toBe(1);
  });

  it("never sends an outbound purchase receipt to AI payment extraction", async () => {
    dispatchAdapters.mockReturnValue([]);
    const source = "Payment confirmed - Your purchase is completed\nTotal US$5,890.00";

    const res = await intakeEvidence("org1", source);

    expect(res.parsed).toBe(0);
    expect(res.usedLlmFallback).toBe(false);
    expect(extractWithLlm).not.toHaveBeenCalled();
    expect(evidence).toHaveLength(0);
  });

  it("does not start a text fallback when the invocation-wide AI deadline budget is exhausted", async () => {
    dispatchAdapters.mockReturnValue([]);
    const aiTimeBudget = { remainingMs: 19_999 };

    const res = await intakeEvidence("org1", "an unseen format", { aiTimeBudget });

    expect(res).toMatchObject({
      parsed: 0,
      usedLlmFallback: false,
      aiFallbackDeferred: true,
    });
    expect(extractWithLlm).not.toHaveBeenCalled();
    expect(aiTimeBudget.remainingMs).toBe(19_999);
  });

  it("reserves the fallback deadline only when deterministic adapters miss", async () => {
    dispatchAdapters.mockReturnValue([]);
    extractWithLlm.mockResolvedValue({ status: "completed", drafts: [] });
    const aiTimeBudget = { remainingMs: 20_000 };

    const res = await intakeEvidence("org1", "an unseen format", { aiTimeBudget });

    expect(res.usedLlmFallback).toBe(true);
    expect(extractWithLlm).toHaveBeenCalledOnce();
    expect(aiTimeBudget.remainingMs).toBe(0);
  });

  it("distinguishes provider failure from a completed empty extraction", async () => {
    dispatchAdapters.mockReturnValue([]);
    extractWithLlm.mockResolvedValue({ status: "unavailable", reason: "provider_error" });

    const res = await intakeEvidence("org1", "an unseen format");

    expect(res).toMatchObject({
      parsed: 0,
      usedLlmFallback: false,
      aiFallbackDeferred: false,
      aiFallbackUnavailable: true,
    });
  });

  it("persists valid rows but marks a partially rejected AI response incomplete", async () => {
    dispatchAdapters.mockReturnValue([]);
    extractWithLlm.mockResolvedValue({
      status: "partial",
      drafts: [draft({ parsedBy: "llm-fallback" })],
      rejectedRows: 1,
    });

    const res = await intakeEvidence("org1", "an unseen mixed-quality format");

    expect(res).toMatchObject({
      parsed: 1,
      usedLlmFallback: true,
      aiFallbackUnavailable: true,
    });
  });

  it("stores a NULL amount as NULL (named no amount — never 0, C-5)", async () => {
    dispatchAdapters.mockReturnValue([draft({ amountCents: null })]);
    await intakeEvidence("org1", "csv with a no-amount row");
    expect(evidence[0].amountCents).toBeNull();
  });

  it("drops a draft with an empty ref (unmatchable) and counts it deduped", async () => {
    dispatchAdapters.mockReturnValue([draft({ claimedRef: "#" })]);
    const res = await intakeEvidence("org1", "csv with a blank ref");
    expect(res.parsed).toBe(0);
    expect(res.deduped).toBe(1);
  });

  // ── PROVENANCE stamping (feat/recon-provenance) ──────────────────────────────────────
  it("DEFAULTS method to 'manual-paste' and sourceDocumentId to NULL (paste route unchanged)", async () => {
    dispatchAdapters.mockReturnValue([draft()]);
    await intakeEvidence("org1", "a pasted remittance"); // no opts → the manual-paste path
    expect(evidence[0].method).toBe("manual-paste");
    expect(evidence[0].sourceDocumentId).toBeNull();
  });

  it("STAMPS method + sourceDocumentId when the poller supplies them (email path)", async () => {
    dispatchAdapters.mockReturnValue([draft()]);
    await intakeEvidence("org1", "an email body blob", { method: "email", sourceDocumentId: "doc_abc" });
    expect(evidence[0].method).toBe("email");
    expect(evidence[0].sourceDocumentId).toBe("doc_abc");
  });

  it("STAMPS method 'email-attachment' for an attachment-origin blob", async () => {
    dispatchAdapters.mockReturnValue([draft()]);
    await intakeEvidence("org1", "a decoded CSV blob", { method: "email-attachment", sourceDocumentId: "doc_csv" });
    expect(evidence[0].method).toBe("email-attachment");
    expect(evidence[0].sourceDocumentId).toBe("doc_csv");
  });

  // ── PR-3 value-level amount guards (verbatim + line-sum) at the intake choke point ────
  it("GUARD 1: an LLM-fallback draft whose amount is NOT in the blob text is stamped amountUnverified and INSERTED (never dropped)", async () => {
    // The LLM fabricated a $1,000.00 amount that appears NOWHERE in the source blob.
    dispatchAdapters.mockReturnValue([]);
    extractWithLlm.mockResolvedValue({
      status: "completed",
      drafts: [draft({ parsedBy: "llm-fallback", amountCents: 100_000 })],
    });
    const blobWithNoSuchAmount = "please see the attached remittance for order 10575115856";
    const res = await intakeEvidence("org1", blobWithNoSuchAmount);
    // COLLECTION-FIRST: the row is INSERTED, not dropped.
    expect(res.parsed).toBe(1);
    expect(evidence).toHaveLength(1);
    // …and flagged so the matcher will cap it at ambiguous.
    expect(evidence[0].rawExtract.amountUnverified).toBe(true);
  });

  it("AI MONEY LAW: an LLM-fallback amount stays unverified even when its digits appear verbatim", async () => {
    dispatchAdapters.mockReturnValue([]);
    extractWithLlm.mockResolvedValue({
      status: "completed",
      drafts: [
        draft({
          parsedBy: "llm-fallback",
          amountCents: 100_000,
          rawExtract: { amountUnverified: true, aiProvider: "openrouter" },
        }),
      ],
    });
    const res = await intakeEvidence(
      "org1",
      "Manheim remittance: order 10575115856 paid $1,000.00 on 8/22"
    );
    expect(res.parsed).toBe(1);
    expect(evidence[0].rawExtract).toMatchObject({
      amountUnverified: true,
      aiProvider: "openrouter",
    });
  });

  it("GUARD 1: an adapter draft whose amount DOES appear in the blob has NO flag (verified row untouched)", async () => {
    dispatchAdapters.mockReturnValue([draft({ amountCents: 100_000 })]);
    // $1,000.00 appears verbatim in the source text the extractor saw.
    const blob = "Manheim remittance: order 10575115856 paid $1,000.00 on 8/22";
    const res = await intakeEvidence("org1", blob);
    expect(res.parsed).toBe(1);
    expect(evidence[0].rawExtract.amountUnverified).toBeUndefined();
  });

  it("GUARD 1: a NULL-amount draft is never flagged (nothing to ground)", async () => {
    dispatchAdapters.mockReturnValue([draft({ amountCents: null })]);
    await intakeEvidence("org1", "order 10575115856, amount to be confirmed");
    expect(evidence[0].rawExtract.amountUnverified).toBeUndefined();
  });

  it("GUARD 2: a blob whose line amounts do NOT sum to a stated total flags ALL its rows", async () => {
    // Two line drafts ($400 + $400 = $800) that carry a stated total of $1,000 → mismatch →
    // every row of the blob is unverified, even though each amount appears verbatim.
    dispatchAdapters.mockReturnValue([
      draft({ claimedRef: "111111", amountCents: 40_000, rawExtract: { statedTotalCents: 100_000 } }),
      draft({ claimedRef: "222222", amountCents: 40_000, rawExtract: { statedTotalCents: 100_000 } }),
    ]);
    const blob = "line one $400.00 for 111111, line two $400.00 for 222222, total $1,000.00";
    const res = await intakeEvidence("org1", blob);
    expect(res.parsed).toBe(2);
    expect(evidence.every((e) => e.rawExtract.amountUnverified === true)).toBe(true);
  });

  it("GUARD 2: a blob whose line amounts DO sum to the stated total is not flagged", async () => {
    dispatchAdapters.mockReturnValue([
      draft({ claimedRef: "111111", amountCents: 40_000, rawExtract: { statedTotalCents: 80_000 } }),
      draft({ claimedRef: "222222", amountCents: 40_000, rawExtract: { statedTotalCents: 80_000 } }),
    ]);
    const blob = "line one $400.00 for 111111, line two $400.00 for 222222, total $800.00";
    await intakeEvidence("org1", blob);
    expect(evidence.every((e) => e.rawExtract.amountUnverified === undefined)).toBe(true);
  });
});
