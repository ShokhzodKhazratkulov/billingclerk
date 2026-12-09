import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * llm-extract.ts — the OpenRouter/Gemini recon fallback extractor. Pins the
 * FAIL-SOFT contract (never throws; failures stay distinguishable) and the NULL-PRIMITIVE GUARD FAMILY
 * (reply-parse lesson): a model that returns the literal null / true / 42 / a bare
 * object (no rows) must yield unavailable without a dereference TypeError. Money is validated
 * at the boundary (garbage row dropped, never a fabricated $0, C-5).
 *
 * Seam: openRouterStructuredJson is mocked; no test calls the real provider.
 */
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));

const openRouterStructuredJson = vi.fn();
vi.mock("@/lib/ai/openrouter", () => {
  return {
    OPENROUTER_DOCUMENT_MODEL: "google/gemini-3-flash-preview",
    openRouterStructuredJson: (...args: unknown[]) => openRouterStructuredJson(...args),
  };
});

import { extractWithLlm } from "./llm-extract";

/** An ok:true result whose forced-tool envelope carries `rows`. */
function okRows(rows: unknown) {
  return {
    ok: true as const,
    data: { rows },
    provenance: {
      provider: "openrouter",
      model: "google/gemini-3-flash-preview",
      requestId: "req-1",
      promptTokens: 1,
      completionTokens: 1,
    },
  };
}

type Extraction = Awaited<ReturnType<typeof extractWithLlm>>;

function draftsFrom(result: Extraction) {
  if (result.status !== "completed") {
    throw new Error(`Expected completed extraction, received ${result.status}`);
  }
  return result.drafts;
}

beforeEach(() => {
  openRouterStructuredJson.mockReset();
});

describe("extractWithLlm — fail-soft + null-primitive guard", () => {
  it("marks the fallback unavailable when OpenRouter is unconfigured", async () => {
    openRouterStructuredJson.mockResolvedValue({ ok: false as const, reason: "unconfigured" });
    expect(await extractWithLlm("some remittance")).toEqual({
      status: "unavailable",
      reason: "unconfigured",
    });
  });

  it("returns a completed empty result on empty input WITHOUT calling the model", async () => {
    expect(await extractWithLlm("   ")).toEqual({ status: "completed", drafts: [] });
    expect(openRouterStructuredJson).not.toHaveBeenCalled();
  });

  it("extracts valid rows from a well-formed {rows:[...]} envelope", async () => {
    openRouterStructuredJson.mockResolvedValue(
      okRows([{ ref: "575112", amountDollars: "1200.00", dateISO: "2026-08-22", payer: "Anew" }])
    );
    const rows = draftsFrom(await extractWithLlm("payment for 575112"));
    expect(rows).toHaveLength(1);
    expect(rows[0].claimedRef).toBe("575112");
    expect(rows[0].amountCents).toBe(120_000);
    expect(rows[0].parsedBy).toBe("llm-fallback");
    expect(rows[0].payerLabel).toBe("Anew");
    expect(rows[0].rawExtract).toMatchObject({
      amountUnverified: true,
      aiProvider: "openrouter",
      aiModel: "google/gemini-3-flash-preview",
      aiRequestId: "req-1",
      aiPromptTokens: 1,
      aiCompletionTokens: 1,
    });
    expect(openRouterStructuredJson.mock.calls[0][0]).toMatchObject({
      schemaName: "haulspan_payment_evidence",
      maxTokens: 4096,
    });
  });

  it("drops a model-invented RBUS date that is not explicitly printed", async () => {
    openRouterStructuredJson.mockResolvedValue(
      okRows([{
        ref: "RBUS-2607-0003-532",
        amountDollars: "5890.00",
        dateISO: "2024-07-09",
        payer: "Ritchie Bros.",
      }])
    );
    const source = [
      "Invoice number RBUS-2607-0003-532",
      "Payment time Jul 09, 03:32 PM",
      "Payment amount US$5,890.00",
    ].join("\n");
    const rows = draftsFrom(await extractWithLlm(source));
    expect(rows[0].evidenceDate).toBeNull();
    expect(rows[0].rawExtract).toMatchObject({
      dateISO: "2024-07-09",
      dateUnverified: true,
    });
  });

  it("keeps a payment date when the complete day is printed in the source", async () => {
    openRouterStructuredJson.mockResolvedValue(
      okRows([{
        ref: "575112",
        amountDollars: "1200.00",
        dateISO: "2026-08-22",
        payer: "Anew",
      }])
    );
    const rows = draftsFrom(
      await extractWithLlm("Payment date 8/22/2026; paid $1,200.00 for load 575112")
    );
    expect(rows[0].evidenceDate).toBe("2026-08-22");
  });

  it("a literal null envelope is unavailable (no dereference throw)", async () => {
    openRouterStructuredJson.mockResolvedValue({ ...okRows([]), data: {} }); // rows undefined
    expect(await extractWithLlm("x")).toEqual({ status: "unavailable", reason: "invalid_response" });
  });

  it("rows that is a bare primitive or object is unavailable", async () => {
    openRouterStructuredJson.mockResolvedValue(okRows(42));
    expect(await extractWithLlm("x")).toEqual({ status: "unavailable", reason: "invalid_response" });
    openRouterStructuredJson.mockResolvedValue(okRows({ ref: "1" })); // object, not array
    expect(await extractWithLlm("x")).toEqual({ status: "unavailable", reason: "invalid_response" });
  });

  it("reports a rejected garbage-money row as partial (never a fabricated $0, C-5)", async () => {
    openRouterStructuredJson.mockResolvedValue(
      okRows([{ ref: "575112", amountDollars: "12-15-2026", dateISO: null, payer: "X" }])
    );
    expect(await extractWithLlm("x")).toEqual({
      status: "partial",
      drafts: [],
      rejectedRows: 1,
    });
  });

  it("rejects a present wrong-typed optional field instead of erasing it as absent", async () => {
    openRouterStructuredJson.mockResolvedValue(
      okRows([{ ref: "575112", amountDollars: 1200, dateISO: null, payer: "X" }])
    );
    expect(await extractWithLlm("x")).toEqual({
      status: "partial",
      drafts: [],
      rejectedRows: 1,
    });
  });

  it("reports an unusable punctuation-only reference as partial, not deduped", async () => {
    openRouterStructuredJson.mockResolvedValue(
      okRows([{ ref: "---", amountDollars: "1200.00", dateISO: null, payer: "X" }])
    );
    expect(await extractWithLlm("x")).toEqual({
      status: "partial",
      drafts: [],
      rejectedRows: 1,
    });
  });

  it("preserves valid siblings while reporting rejected provider rows", async () => {
    openRouterStructuredJson.mockResolvedValue(
      okRows([
        { ref: "575112", amountDollars: "1200.00", dateISO: null, payer: "X" },
        { ref: "575113", amountDollars: "not money", dateISO: null, payer: "X" },
      ])
    );
    expect(await extractWithLlm("x")).toMatchObject({
      status: "partial",
      rejectedRows: 1,
      drafts: [{ claimedRef: "575112", amountCents: 120_000 }],
    });
  });

  it("a row with a present ref but NO amount is kept with null cents", async () => {
    openRouterStructuredJson.mockResolvedValue(
      okRows([{ ref: "575112", amountDollars: null, dateISO: null, payer: "X" }])
    );
    const rows = draftsFrom(await extractWithLlm("x"));
    expect(rows).toHaveLength(1);
    expect(rows[0].amountCents).toBeNull();
  });

  it("a model/HTTP error remains distinguishable from no rows", async () => {
    openRouterStructuredJson.mockResolvedValue({ ok: false as const, reason: "provider_error" });
    expect(await extractWithLlm("x")).toEqual({ status: "unavailable", reason: "provider_error" });
  });

  it("a timeout remains distinguishable from no rows", async () => {
    openRouterStructuredJson.mockResolvedValue({ ok: false as const, reason: "timeout" });
    expect(await extractWithLlm("x")).toEqual({ status: "unavailable", reason: "timeout" });
  });

  it("a transport that unexpectedly throws becomes unavailable (never propagates)", async () => {
    openRouterStructuredJson.mockRejectedValue(new Error("network down"));
    expect(await extractWithLlm("x")).toEqual({ status: "unavailable", reason: "provider_error" });
  });

  it("a no-tool-output result is unavailable", async () => {
    openRouterStructuredJson.mockResolvedValue({ ok: false as const, reason: "invalid_response" });
    expect(await extractWithLlm("x")).toEqual({ status: "unavailable", reason: "invalid_response" });
  });

  it("caps at MAX_ROWS and reports the omitted provider rows as partial", async () => {
    const many = Array.from({ length: 250 }, (_, i) => ({
      ref: `R${i}`,
      amountDollars: "100.00",
      dateISO: null,
      payer: "X",
    }));
    openRouterStructuredJson.mockResolvedValue(okRows(many));
    const result = await extractWithLlm("x");
    expect(result.status).toBe("partial");
    if (result.status !== "partial") throw new Error("Expected partial extraction");
    expect(result.drafts).toHaveLength(200); // MAX_ROWS
    expect(result.rejectedRows).toBe(50);
  });
});
