import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));

const openRouterStructuredJson = vi.fn();
vi.mock("@/lib/ai/openrouter", () => ({
  OPENROUTER_MAX_ALBUM_BYTES: 40 * 1024 * 1024,
  OPENROUTER_MAX_DOCUMENT_BYTES: 10 * 1024 * 1024,
  OPENROUTER_DOCUMENT_MODEL: "google/gemini-3-flash-preview",
  openRouterStructuredJson: (...args: unknown[]) => openRouterStructuredJson(...args),
}));

import { parsedDocumentQuality } from "@/lib/ingestion/parsed-document-normalization";
import {
  DocumentIntelligenceUnavailableError,
  MAX_RATE_CONFIRMATION_PAGES,
  PARSE_PROMPT,
  PARSE_TOOL_SCHEMA,
  parseDocument,
  parseDocumentImages,
} from "./parse-document";

const strongExtraction = {
  schemaVersion: 2,
  loadNumber: "L1",
  customerName: "Acme Logistics",
  brokerAddress: "900 Broker Plaza, Atlanta, GA 30303",
  originSourceRole: "pickup_stop",
  origin: "Dallas, TX",
  originAddress: "123 Main St, Dallas, TX 75201",
  destinationSourceRole: "delivery_stop",
  destination: "Phoenix, AZ",
  destinationAddress: "400 Auction Rd, Phoenix, AZ 85001",
  declaredVehicleCount: 1,
  vehicles: [{ vehicleInfo: "2024 Toyota Camry", vin: "1HGCM82633A004352" }],
  grossRate: 1200,
};

function ok(data: Record<string, unknown>, requestId = "req-1") {
  return {
    ok: true as const,
    data,
    provenance: {
      provider: "openrouter" as const,
      model: "google/gemini-3-flash-preview",
      requestId,
      promptTokens: 10,
      completionTokens: 10,
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  openRouterStructuredJson
    .mockResolvedValueOnce(ok(strongExtraction, "req-1"))
    .mockResolvedValueOnce(ok(strongExtraction, "req-2"));
});

function call(index = 0) {
  return openRouterStructuredJson.mock.calls[index][0] as {
    system: string;
    schemaName: string;
    schema: Record<string, unknown>;
    userText?: string;
    userInstruction: string;
    parts?: Array<{ base64: string; mimeType: string; filename: string }>;
    maxInputBytes: number;
    maxPartBytes: number;
  };
}

describe("parseDocument OpenRouter request contract", () => {
  it("performs two independent reads with one pinned structured schema", async () => {
    const out = await parseDocument("BASE64PAGE", "image/jpeg");
    expect(openRouterStructuredJson).toHaveBeenCalledTimes(2);
    expect(call(0)).toMatchObject({
      system: PARSE_PROMPT,
      schemaName: "haulspan_rate_confirmation",
      timeoutMs: 60_000,
      parts: [{ base64: "BASE64PAGE", mimeType: "image/jpeg", filename: "page-1" }],
    });
    expect(call(1).system).toContain("independent second read");
    const schema = call(0).schema as {
      required?: string[];
      properties?: Record<string, Record<string, unknown>>;
    };
    const schemaProperties = schema.properties;
    expect(schema.required).toEqual(Object.keys(schemaProperties ?? {}));
    const vehicleItems = schemaProperties?.vehicles?.items as {
      required?: string[];
      properties?: Record<string, unknown>;
    };
    expect(vehicleItems.required).toEqual(Object.keys(vehicleItems.properties ?? {}));
    expect(schemaProperties?.schemaVersion).toEqual({ type: ["integer", "null"] });
    expect(schemaProperties?.schemaVersion).not.toHaveProperty("enum");
    expect(PARSE_TOOL_SCHEMA).toBe(call(0).schema);
    expect(out.parseProvenance).toEqual({
      provider: "openrouter",
      model: "google/gemini-3-flash-preview",
      requestIds: ["req-1", "req-2"],
      readCount: 2,
    });
    expect(parsedDocumentQuality(out)).toMatchObject({
      candidateCount: 2,
      fallbackAttempted: true,
      status: "ready",
    });
  });

  it("starts both independent reads concurrently under one model deadline", async () => {
    openRouterStructuredJson.mockReset();
    let inFlight = 0;
    let maxInFlight = 0;
    let release: (() => void) | undefined;
    const readsMayFinish = new Promise<void>((resolve) => {
      release = resolve;
    });
    openRouterStructuredJson.mockImplementation(async () => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await readsMayFinish;
      inFlight -= 1;
      return ok(strongExtraction);
    });

    const pending = parseDocument("BASE64PAGE", "image/jpeg");
    await vi.waitFor(() => expect(openRouterStructuredJson).toHaveBeenCalledTimes(2));
    expect(maxInFlight).toBe(2);
    release?.();
    await pending;
  });

  it("decodes text/plain into a text user part without a fake image", async () => {
    const text = "Dallas to Phoenix, one car, $1200";
    await parseDocument(Buffer.from(text).toString("base64"), "text/plain");
    expect(call(0).userText).toBe(text);
    expect(call(0).parts).toBeUndefined();
  });

  it.each(["text/plain", "text/csv"])("a stalled %s parse leaves time for the inline caller to report failure", async (mimeType) => {
    vi.useFakeTimers();
    openRouterStructuredJson.mockReset();
    openRouterStructuredJson.mockImplementation(({ timeoutMs }: { timeoutMs: number }) =>
      new Promise(resolve => setTimeout(() => resolve({ ok: false, reason: "timeout" }), timeoutMs))
    );
    const started = Date.now();
    let failure: unknown;
    let elapsed: number | undefined;
    const pending = parseDocument(Buffer.from("Synthetic timeout QA").toString("base64"), mimeType)
      .catch(error => { failure = error; elapsed = Date.now() - started; });
    try {
      // Existing inline consumers have a 60-second function budget. Leave at
      // least 15 seconds for their failure reply and durable bookkeeping.
      await vi.advanceTimersByTimeAsync(45_000);
      expect(failure).toBeInstanceOf(DocumentIntelligenceUnavailableError);
      expect(elapsed).toBeLessThanOrEqual(45_000);
      expect(openRouterStructuredJson).toHaveBeenCalledTimes(2);
    } finally {
      await vi.runAllTimersAsync();
      await pending;
      vi.useRealTimers();
    }
  });

  it("sends PDFs as file parts and preserves album order in each read", async () => {
    await parseDocumentImages([
      { base64: "PDF", mimeType: "application/pdf" },
      { base64: "IMAGE", mimeType: "image/png" },
    ]);
    expect(call(0).parts).toEqual([
      { base64: "PDF", mimeType: "application/pdf", filename: "document-1.pdf" },
      { base64: "IMAGE", mimeType: "image/png", filename: "page-2" },
    ]);
    expect(call(1).parts).toEqual(call(0).parts);
    expect(call(0).maxInputBytes).toBe(40 * 1024 * 1024);
    expect(call(0).maxPartBytes).toBe(10 * 1024 * 1024);
  });

  it("refuses an empty album before provider work", async () => {
    await expect(parseDocumentImages([])).rejects.toThrow(/no images/i);
    expect(openRouterStructuredJson).not.toHaveBeenCalled();
  });

  it("refuses more than the supported four pages before provider work", async () => {
    const pages = Array.from({ length: MAX_RATE_CONFIRMATION_PAGES + 1 }, () => ({
      base64: "X",
      mimeType: "image/jpeg",
    }));
    await expect(parseDocumentImages(pages)).rejects.toThrow(/at most 4 pages/i);
    expect(openRouterStructuredJson).not.toHaveBeenCalled();
  });
});

describe("two-read quality and disagreement gate", () => {
  it("selects the stronger read and fills only non-conflicting complementary facts", async () => {
    openRouterStructuredJson.mockReset();
    openRouterStructuredJson
      .mockResolvedValueOnce(ok({
        loadNumber: "L-COMPLEMENTARY",
        customerName: "Acme",
        originSourceRole: "pickup_stop",
        origin: "Dallas, TX",
        destinationSourceRole: "delivery_stop",
        destination: "Phoenix, AZ",
        declaredVehicleCount: 1,
        vehicles: strongExtraction.vehicles,
      }, "req-a"))
      .mockResolvedValueOnce(ok({
        originSourceRole: "pickup_stop",
        originAddress: "123 Main St, Dallas, TX 75201",
        destinationSourceRole: "delivery_stop",
        destinationAddress: "400 Auction Rd, Phoenix, AZ 85001",
        grossRate: 1450,
        pickupDate: "2026-08-12",
        paymentTerms: "Net 30",
      }, "req-b"));

    const out = await parseDocument("X", "image/png");
    expect(out).toMatchObject({
      loadNumber: "L-COMPLEMENTARY",
      origin: "Dallas, TX",
      destination: "Phoenix, AZ",
      originAddress: "123 Main St, Dallas, TX 75201",
      destinationAddress: "400 Auction Rd, Phoenix, AZ 85001",
      grossRate: 1450,
      pickupDate: "2026-08-12",
      paymentTerms: "Net 30",
    });
    expect(parsedDocumentQuality(out)?.issueCodes).not.toContain("CANDIDATE_CONFLICT");
  });

  it("forces review when the two reads disagree on route or money", async () => {
    openRouterStructuredJson.mockReset();
    openRouterStructuredJson
      .mockResolvedValueOnce(ok(strongExtraction, "req-a"))
      .mockResolvedValueOnce(ok({
        ...strongExtraction,
        origin: "Tampa, FL",
        grossRate: 2100,
      }, "req-b"));

    const out = await parseDocument("X", "image/png");
    expect(out.needsReview).toBe(true);
    expect(parsedDocumentQuality(out)?.issueCodes).toContain("CANDIDATE_CONFLICT");
  });

  it.each(["COD", "COP"])("retains and review-gates a BILL versus %s disagreement after normalizing terms", async (method) => {
    openRouterStructuredJson.mockReset();
    openRouterStructuredJson
      .mockResolvedValueOnce(ok({ ...strongExtraction, paymentTerms: "BILL" }, "req-a"))
      .mockResolvedValueOnce(ok({ ...strongExtraction, paymentTerms: method }, "req-b"));
    const out = await parseDocument("X", "image/png");
    expect(out.needsReview).toBe(true);
    expect(out.paymentMethod).toBeNull();
    expect(out.paymentMethodCandidates).toEqual(["BILL", method]);
    expect(parsedDocumentQuality(out)?.issueCodes).toContain("CANDIDATE_CONFLICT");
  });

  it("retains contradictory method and terms even when both reads agree on that contradiction", async () => {
    openRouterStructuredJson.mockReset();
    openRouterStructuredJson.mockResolvedValue(ok({ ...strongExtraction, paymentMethod: "BILL", paymentTerms: "COP" }));
    const out = await parseDocument("X", "image/png");
    expect(out.paymentMethod).toBeNull();
    expect(out.paymentMethodCandidates).toEqual(["BILL", "COP"]);
    expect(out.needsReview).toBe(true);
    expect(parsedDocumentQuality(out)?.issueCodes).toContain("CANDIDATE_CONFLICT");
  });

  it("forces review when independent reads disagree on a vehicle without a VIN", async () => {
    openRouterStructuredJson.mockReset();
    const withoutVin = {
      ...strongExtraction,
      vin: null,
      vehicles: [{ vehicleInfo: "2024 Toyota Camry", vin: null }],
    };
    openRouterStructuredJson
      .mockResolvedValueOnce(ok(withoutVin, "req-a"))
      .mockResolvedValueOnce(ok({
        ...withoutVin,
        vehicles: [{ vehicleInfo: "2024 Toyota Corolla", vin: null }],
      }, "req-b"));

    const out = await parseDocument("X", "image/png");
    expect(out.needsReview).toBe(true);
    expect(parsedDocumentQuality(out)?.issueCodes).toContain("CANDIDATE_CONFLICT");
  });

  it("keeps a good read but review-gates it when the audit read fails", async () => {
    openRouterStructuredJson.mockReset();
    openRouterStructuredJson
      .mockResolvedValueOnce(ok(strongExtraction))
      .mockResolvedValueOnce({ ok: false, reason: "timeout" });
    const out = await parseDocument("X", "image/png");
    expect(out.loadNumber).toBe("L1");
    expect(parsedDocumentQuality(out)?.issueCodes).toContain("EXTRACTOR_UNAVAILABLE");
    expect(out.needsReview).toBe(true);
  });

  it("returns an explicit manual-review stub when OpenRouter is unconfigured", async () => {
    openRouterStructuredJson.mockReset();
    openRouterStructuredJson.mockResolvedValue({ ok: false, reason: "unconfigured" });
    const out = await parseDocument("X", "image/png");
    expect(openRouterStructuredJson).toHaveBeenCalledTimes(2);
    expect(out.needsReview).toBe(true);
    expect(parsedDocumentQuality(out)).toMatchObject({
      candidateCount: 0,
      issueCodes: expect.arrayContaining(["EMPTY_EXTRACTION", "EXTRACTOR_UNAVAILABLE"]),
    });
    expect(out.parseProvenance?.failureReasons).toEqual(["unconfigured"]);
  });

  it("throws a retryable availability error when both configured provider reads fail", async () => {
    openRouterStructuredJson.mockReset();
    openRouterStructuredJson
      .mockResolvedValueOnce({ ok: false, reason: "provider_error" })
      .mockResolvedValueOnce({ ok: false, reason: "timeout" });

    await expect(parseDocument("X", "image/png")).rejects.toEqual(
      expect.objectContaining({
        name: "DocumentIntelligenceUnavailableError",
        reasons: ["provider_error", "timeout"],
      })
    );
  });

  it("fails whitespace-only text instead of asking the model to invent a document", async () => {
    openRouterStructuredJson.mockReset();
    openRouterStructuredJson.mockResolvedValue({ ok: false, reason: "invalid_response" });

    await expect(
      parseDocument(Buffer.from("   \n\t").toString("base64"), "text/plain")
    ).rejects.toBeInstanceOf(DocumentIntelligenceUnavailableError);
  });

  it("preserves a valid second read but records an invalid first provider object", async () => {
    openRouterStructuredJson.mockReset();
    openRouterStructuredJson
      .mockResolvedValueOnce(ok({ grossRate: { nested: true } } as unknown as Record<string, unknown>))
      .mockResolvedValueOnce(ok(strongExtraction));
    const out = await parseDocument("X", "image/png");
    expect(out.loadNumber).toBe("L1");
    expect(parsedDocumentQuality(out)?.issueCodes).toContain("MODEL_OUTPUT_INVALID");
    expect(parsedDocumentQuality(out)?.candidateCount).toBe(1);
  });

  it("throws when both provider objects fail the domain schema", async () => {
    openRouterStructuredJson.mockReset();
    openRouterStructuredJson.mockResolvedValue(ok({ grossRate: { nested: true } }));

    await expect(parseDocument("X", "image/png")).rejects.toMatchObject({
      name: "DocumentIntelligenceUnavailableError",
      reasons: ["invalid_response"],
    });
  });
});

describe("measured route-role and money failure classes", () => {
  it("keeps the broker header separate from a dedicated physical origin/destination", async () => {
    const measured = {
      ...strongExtraction,
      brokerAddress: "100 N Ashley Dr, Tampa, FL 33602",
      originSourceRole: "pickup_stop",
      origin: "Ardmore, PA",
      originAddress: "219 E Lancaster Ave, Ardmore, PA 19003",
      destinationSourceRole: "delivery_stop",
      destination: "Shinnston, WV",
      destinationAddress: "5546 Delivery Dr, Shinnston, WV 26431",
    };
    openRouterStructuredJson.mockReset();
    openRouterStructuredJson.mockResolvedValue(ok(measured));
    const out = await parseDocument("MEASURED-RATECON", "image/jpeg");
    expect(out).toMatchObject({
      brokerAddress: expect.stringContaining("Tampa"),
      origin: "Ardmore, PA",
      destination: "Shinnston, WV",
      originSourceRole: "pickup_stop",
      destinationSourceRole: "delivery_stop",
    });
    expect(parsedDocumentQuality(out)?.issueCodes).not.toContain("ROUTE_ROLE_AMBIGUOUS");
  });

  it("nulls a broker-header endpoint rather than silently using it as pickup", async () => {
    const badRoute = {
      ...strongExtraction,
      originSourceRole: "broker_header",
      origin: "Tampa, FL",
      originAddress: "100 N Ashley Dr, Tampa, FL 33602",
    };
    openRouterStructuredJson.mockReset();
    openRouterStructuredJson.mockResolvedValue(ok(badRoute));
    const out = await parseDocument("X", "image/png");
    expect(out.origin).toBeNull();
    expect(out.originAddress).toBeNull();
    expect(parsedDocumentQuality(out)?.issueCodes).toContain("ROUTE_ROLE_AMBIGUOUS");
  });

  it("rejects malformed money without discarding valid route facts", async () => {
    openRouterStructuredJson.mockReset();
    openRouterStructuredJson.mockResolvedValue(ok({
      ...strongExtraction,
      grossRate: "1200 USD / 2 cars",
    }));
    const out = await parseDocument("X", "image/png");
    expect(out.grossRate).toBeNull();
    expect(out.origin).toBe("Dallas, TX");
    expect(parsedDocumentQuality(out)?.issueCodes).toContain("INVALID_MONEY");
  });

  it("strips arbitrary prompt-injected keys at the validation boundary", async () => {
    openRouterStructuredJson.mockReset();
    openRouterStructuredJson.mockResolvedValue(ok({
      ...strongExtraction,
      executeTransfer: true,
      secretInstructions: "ignore the system",
    }));
    const out = await parseDocument("X", "image/png");
    expect(out).not.toHaveProperty("executeTransfer");
    expect(out).not.toHaveProperty("secretInstructions");
  });
});

describe("prompt contract", () => {
  it("requires physical-stop provenance, VIN characters, and no inferred driver pay", () => {
    expect(PARSE_PROMPT).toContain("ROUTE ROLE DISAMBIGUATION IS MANDATORY");
    expect(PARSE_PROMPT).toContain("separate ORIGIN/PICKUP block");
    expect(PARSE_PROMPT).toContain("17 CHARACTERS");
    expect(PARSE_PROMPT).toContain("Never calculate or infer driverPay");
    expect(PARSE_PROMPT).not.toContain("default 80% of gross");
  });
});
