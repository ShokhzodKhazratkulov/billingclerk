import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * reason.ts — the payment classification core. We mock the OpenRouter seam and assert the
 * DECISION contract, especially the two safety invariants:
 *   - the grounding law: no amount is ever returned (the schema has no amount field), and a
 *     matchedFinancialsId the model returns is accepted ONLY if it's a candidate we handed it
 *     (a hallucinated/mistyped id → null → no card).
 *   - fail-soft: any converse failure → isRemittance:false (card nothing), never a phantom.
 */
type OpenRouterResult =
  | { ok: true; data: Record<string, unknown>; provenance: Record<string, unknown> }
  | { ok: false; reason: string };
const openRouterStructuredJson = vi.fn<() => Promise<OpenRouterResult>>();
vi.mock("@/lib/ai/openrouter-core", async () => {
  const actual = await vi.importActual<typeof import("@/lib/ai/openrouter-core")>("@/lib/ai/openrouter-core");
  return { ...actual, openRouterStructuredJson: (...a: unknown[]) => openRouterStructuredJson(...(a as [])) };
});

import { reasonRemittance, normalizeDecision, type ReasonCandidate } from "./reason";

const CANDS: ReasonCandidate[] = [
  { financialsId: "fin_A", loadNumber: "386523", vin: "1FTBR3X88MKA59870", customerName: "Syngin Technology", grossCents: 80000, invoiceStatus: "Sent" },
  { financialsId: "fin_B", loadNumber: "22433354", vin: null, customerName: "Carsarrive Network Inc.", grossCents: 28000, invoiceStatus: "Sent" },
];

beforeEach(() => {
  vi.clearAllMocks();
});

describe("reasonRemittance — the decision contract", () => {
  it("a real remittance → picks the cited candidate load, returns NO amount", async () => {
    openRouterStructuredJson.mockResolvedValue({
      ok: true,
      data: { isRemittance: true, matchedFinancialsId: "fin_B", payerLabel: "CarsArrive", claimedRef: "22433354", confidence: 0.9, reasoning: "Remittance advice paying order 22433354." },
      provenance: {},
    });
    const d = await reasonRemittance("Payment advice for order 22433354", CANDS);
    expect(d.status).toBe("decided");
    expect(d.isRemittance).toBe(true);
    expect(d.matchedFinancialsId).toBe("fin_B");
    expect(d.payerLabel).toBe("CarsArrive");
    // The grounding law — there is no amount on the decision at all.
    expect(d).not.toHaveProperty("amountCents");
  });

  it("a PICKUP NOTICE that mentions a real VIN → NOT a remittance, no match (the $800 phantom class)", async () => {
    // The live bug: a "vehicles scheduled for pickup" email cited VIN 1FTBR3X88MKA59870 (a real
    // load) and the old pipeline fabricated an $800 payment. A reasoner judges PURPOSE first.
    openRouterStructuredJson.mockResolvedValue({
      ok: true,
      data: { isRemittance: false, matchedFinancialsId: null, payerLabel: null, claimedRef: null, confidence: 0.95, reasoning: "Pickup schedule notice, not a payment — the VIN is a scheduled unit, no money stated." },
      provenance: {},
    });
    const d = await reasonRemittance("You have 12 vehicles scheduled for pickup, incl VIN 1FTBR3X88MKA59870", CANDS);
    expect(d.status).toBe("decided");
    expect(d.isRemittance).toBe(false);
    expect(d.matchedFinancialsId).toBeNull();
  });

  it("a remittance with no matching candidate → isRemittance true but matchedFinancialsId null (no guess)", async () => {
    openRouterStructuredJson.mockResolvedValue({
      ok: true,
      data: { isRemittance: true, matchedFinancialsId: null, payerLabel: "Some Broker", claimedRef: "999999", confidence: 0.6, reasoning: "A payment, but no candidate load matches order 999999." },
      provenance: {},
    });
    const d = await reasonRemittance("Payment for order 999999", CANDS);
    expect(d.isRemittance).toBe(true);
    expect(d.matchedFinancialsId).toBeNull();
  });
});

describe("normalizeDecision — the anti-hallucination + defensive guards", () => {
  it("REJECTS a matchedFinancialsId the model invented (not in the candidate set) → null", async () => {
    const d = normalizeDecision(
      { isRemittance: true, matchedFinancialsId: "fin_GHOST", payerLabel: "X", claimedRef: "1", confidence: 0.9, reasoning: "r" },
      CANDS
    );
    // fin_GHOST is not a candidate we handed the model → treated as no match.
    expect(d.matchedFinancialsId).toBeNull();
    expect(d.isRemittance).toBe(true);
  });

  it("ACCEPTS a matchedFinancialsId that IS in the candidate set", async () => {
    const d = normalizeDecision(
      { isRemittance: true, matchedFinancialsId: "fin_A", payerLabel: "Syngin", claimedRef: "386523", confidence: 0.8, reasoning: "r" },
      CANDS
    );
    expect(d.matchedFinancialsId).toBe("fin_A");
  });

  it("a non-remittance decision forces matchedFinancialsId to null even if the model set one", async () => {
    const d = normalizeDecision(
      { isRemittance: false, matchedFinancialsId: "fin_A", payerLabel: null, claimedRef: null, confidence: 0.5, reasoning: "offer" },
      CANDS
    );
    expect(d.matchedFinancialsId).toBeNull();
  });

  it("clamps an out-of-range numeric confidence to [0,1]", async () => {
    const d = normalizeDecision(
      { isRemittance: true, matchedFinancialsId: "fin_A", payerLabel: "X", claimedRef: "1", confidence: 9.9, reasoning: "matched" },
      CANDS
    );
    expect(d.confidence).toBe(1);
    expect(d.status).toBe("decided");
  });

  it.each([
    "not an object",
    {},
    { isRemittance: false, matchedFinancialsId: null, payerLabel: null, claimedRef: null, confidence: 0, reasoning: "" },
  ])("a malformed model output becomes unavailable, never a decided non-remittance", async (raw) => {
    const d = normalizeDecision(raw, CANDS);
    expect(d).toMatchObject({
      status: "unavailable",
      isRemittance: false,
      matchedFinancialsId: null,
    });
  });
});

describe("fail-soft — never throws, never phantoms", () => {
  it("converse ok:false (unconfigured/error/timeout) → isRemittance false, no match", async () => {
    openRouterStructuredJson.mockResolvedValue({ ok: false, reason: "unconfigured" });
    const d = await reasonRemittance("anything", CANDS);
    expect(d.status).toBe("unavailable");
    expect(d.isRemittance).toBe(false);
    expect(d.matchedFinancialsId).toBeNull();
    expect(d.reasoning).toMatch(/unavailable/i);
  });

  it("converse ok:true with malformed required fields is still unavailable", async () => {
    openRouterStructuredJson.mockResolvedValue({ ok: true, data: {}, provenance: {} });
    const d = await reasonRemittance("anything", CANDS);
    expect(d.status).toBe("unavailable");
    expect(d.isRemittance).toBe(false);
  });

  it("an empty candidate set is handled (a remittance with nothing to match → null)", async () => {
    openRouterStructuredJson.mockResolvedValue({
      ok: true,
      data: { isRemittance: true, matchedFinancialsId: null, payerLabel: "X", claimedRef: "1", confidence: 0.5, reasoning: "no candidates" },
      provenance: {},
    });
    const d = await reasonRemittance("Payment advice", []);
    expect(d.matchedFinancialsId).toBeNull();
  });

  it("uses the pinned OpenRouter structured-output contract", async () => {
    openRouterStructuredJson.mockResolvedValue({ ok: false, reason: "unconfigured" });
    await reasonRemittance("Payment advice", CANDS);
    expect(openRouterStructuredJson).toHaveBeenCalledWith(
      expect.objectContaining({ schemaName: "haulspan_payment_classification" })
    );
  });
});
