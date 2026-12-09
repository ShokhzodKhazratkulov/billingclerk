import { describe, it, expect, vi, beforeEach } from "vitest";
import type { CustomerCreditDecision } from "@/lib/credit-limit";

/**
 * Telegram album/single ingestion: one Load, one Document per page, parse
 * snapshot and ingestion receipt on page one, stable source/hash provenance.
 * Parser, R2, customer resolution and config reads are mocked. Shared money,
 * content hashing and album hashing execute their real implementations.
 */
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));
const auditMocks = vi.hoisted(() => ({ logAction: vi.fn() }));
vi.mock("@/lib/audit", () => ({
  logAction: (...args: unknown[]) => auditMocks.logAction(...args),
  systemActor: (orgId: string, label: string) => ({
    orgId,
    userId: `system:${label}`,
    email: `${label}@system.local`,
    role: "system",
  }),
}));
vi.mock("@/lib/p6/legacy-sync", () => ({
  syncLegacyLoadAggregateTx: vi.fn(async () => ({
    orderId: "p6o_load1",
    vehicleCount: 1,
    hasFinancials: true,
  })),
}));

const parseDocument = vi.fn();
const parseDocumentImages = vi.fn();
const DocumentIntelligenceUnavailableError = vi.hoisted(() =>
  class DocumentIntelligenceUnavailableError extends Error {
    constructor(readonly reasons: string[]) {
      super("Document intelligence is temporarily unavailable");
      this.name = "DocumentIntelligenceUnavailableError";
    }
  }
);
vi.mock("@/lib/ai/parse-document", () => ({
  DocumentIntelligenceUnavailableError,
  MAX_RATE_CONFIRMATION_PAGES: 4,
  parseDocument: (...a: unknown[]) => parseDocument(...a),
  parseDocumentImages: (...a: unknown[]) => parseDocumentImages(...a),
}));
vi.mock("@/lib/ai/openrouter", () => ({
  OPENROUTER_MAX_ALBUM_BYTES: 40 * 1024 * 1024,
}));

const uploadDocumentBytes = vi.fn();
const createDocumentRow = vi.fn();
vi.mock("@/lib/documents", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/documents")>();
  return {
    ...real, // keep the REAL parsedGrossCentsOrNull (money boundary)
    uploadDocumentBytes: (...a: unknown[]) => uploadDocumentBytes(...a),
    createDocumentRow: (...a: unknown[]) => createDocumentRow(...a),
  };
});

// v1.2 LOCAL verification — mocked so the wiring (verification stamped on page 1,
// explicit-false folds needsReview, a reader THROW never breaks ingest) is asserted
// deterministically without exercising unpdf/OCR here (those are tested in
// verification/verify-parse.test.ts). Default: an all-null "couldn't check" snapshot.
const verifyParsedClaims = vi.fn();
const verifyParsedClaimsAlbum = vi.fn();
vi.mock("@/lib/verification/verify-parse", () => ({
  verifyParsedClaims: (...a: unknown[]) => verifyParsedClaims(...a),
  verifyParsedClaimsAlbum: (...a: unknown[]) => verifyParsedClaimsAlbum(...a),
  verificationRequiresReview: (value: Record<string, unknown> | null) =>
    value != null && (
      value.reviewRequired === true || value.grossConfirmed === false || value.vinConfirmed === false
    ),
}));
const NULL_SNAPSHOT = { grossConfirmed: null, vinConfirmed: null, method: null, checkedAt: "2026-07-15T12:00:00.000Z" };

// vi.fn<> gives a variadic call signature (wrapper spread typechecks) with an
// arg-ignoring impl (no unused-var warning). Wrapper defers the ref past the hoist.
const resolveCustomerId = vi.fn<(...a: unknown[]) => Promise<{ id: string; status: string }>>(
  async () => ({ id: "cust1", status: "Active" })
);
vi.mock("@/lib/customer", () => ({ resolveCustomerId: (...a: unknown[]) => resolveCustomerId(...a) }));
const evaluateCustomerCreditForLoadTx = vi.hoisted(() => vi.fn<
  (...args: unknown[]) => Promise<CustomerCreditDecision | null>
>(async () => null));
vi.mock("@/lib/credit-limit-server", () => ({
  evaluateCustomerCreditForLoadTx: (...args: unknown[]) =>
    evaluateCustomerCreditForLoadTx(...args),
}));

// withOrg runs the callback against a tx we install per test.
let currentTx: {
  orgConfig: { findUnique: ReturnType<typeof vi.fn> };
  load: { create: ReturnType<typeof vi.fn> };
  ingestionLog: { create: ReturnType<typeof vi.fn> };
};
vi.mock("@/lib/with-org", () => ({
  withOrg: vi.fn(async (_o: string, fn: (tx: unknown) => unknown) => fn(currentTx)),
}));

import { ingestDocument, ingestAlbum, type AlbumMember } from "./ingest";
import { sha256Hex } from "@/lib/content-hash";
import { albumContentHash } from "./album-hash";
import { PermanentIngestionInputError } from "./ingestion-errors";

let createDocCalls: Array<Record<string, unknown>>;
let loadCreateArg: { data: Record<string, unknown> } | undefined;

beforeEach(() => {
  vi.clearAllMocks();
  createDocCalls = [];
  loadCreateArg = undefined;
  // Default verification: "couldn't check" (all-null) — never flags anything.
  verifyParsedClaims.mockResolvedValue(NULL_SNAPSHOT);
  verifyParsedClaimsAlbum.mockResolvedValue(NULL_SNAPSHOT);
  createDocumentRow.mockImplementation(async (_tx: unknown, input: Record<string, unknown>) => {
    createDocCalls.push(input);
    return { id: `doc${createDocCalls.length}` };
  });
  currentTx = {
    // default_company_keep unset → normalizeCompanyKeep falls back (company driver).
    orgConfig: { findUnique: vi.fn(async () => null) },
    load: {
      create: vi.fn(async (arg: { data: Record<string, unknown> }) => {
        loadCreateArg = arg;
        return { id: "load1", loadNumber: "L1", customerName: "Acme", financials: { grossRate: 120000 } };
      }),
    },
    ingestionLog: { create: vi.fn(async () => ({ id: "log1" })) },
  };
});

const PARSE_RESULT = {
  grossRate: 1200,
  customerName: "Acme",
  origin: "Dallas, TX",
  destination: "Phoenix, AZ",
  vin: "1HG",
  parseQuality: {
    version: 1,
    status: "ready",
    score: 12,
    maxScore: 18,
    issueCodes: [],
    candidateCount: 2,
    fallbackAttempted: true,
  },
};

describe("ingestAlbum — one Load, N Documents", () => {
  const members: AlbumMember[] = [
    { base64: "P1", buffer: Buffer.from("page-one-bytes"), mimeType: "image/jpeg", filename: "p1.jpg" },
    { base64: "P2", buffer: Buffer.from("page-two-bytes"), mimeType: "image/jpeg", filename: "p2.jpg" },
    { base64: "P3", buffer: Buffer.from("page-three-bytes"), mimeType: "image/png", filename: "p3.png" },
  ];

  beforeEach(() => {
    parseDocumentImages.mockResolvedValue(PARSE_RESULT);
    // Each page stored to its own R2 key; sha256 = the page's real byte hash.
    uploadDocumentBytes.mockImplementation(async (bytes: Buffer, opts: { filename: string }) => ({
      key: `documents/org1/2026/07/${opts.filename}`,
      sha256: sha256Hex(bytes),
      sizeBytes: bytes.length,
    }));
  });

  it("runs ONE multi-image parse (never per-page)", async () => {
    await ingestAlbum(members, "Telegram Album (async)", "org1");
    expect(parseDocumentImages).toHaveBeenCalledTimes(1);
    expect(parseDocument).not.toHaveBeenCalled();
    // Called with the ordered page images.
    expect(parseDocumentImages.mock.calls[0][0]).toEqual([
      { base64: "P1", mimeType: "image/jpeg" },
      { base64: "P2", mimeType: "image/jpeg" },
      { base64: "P3", mimeType: "image/png" },
    ]);
  });

  it("creates exactly ONE Load", async () => {
    parseDocumentImages.mockResolvedValueOnce({ ...PARSE_RESULT, paymentMethod: "COD", paymentTerms: null });
    await ingestAlbum(members, "s", "org1");
    expect(currentTx.load.create).toHaveBeenCalledTimes(1);
    expect(loadCreateArg?.data).toMatchObject({ paymentMethod: "COD", paymentTerms: null });
  });

  it("requires manual verification of COP collection before any storage or load write", async () => {
    parseDocumentImages.mockResolvedValueOnce({ ...PARSE_RESULT, paymentMethod: "COP" });
    await expect(ingestAlbum(members, "s", "org1")).rejects.toThrow("Verify the amount to collect at pickup");
    expect(currentTx.load.create).not.toHaveBeenCalled();
    expect(uploadDocumentBytes).not.toHaveBeenCalled();
  });

  it("receipts the rate-con load creation in the persistence transaction", async () => {
    await ingestAlbum(members, "Telegram Album (async)", "org1");
    expect(auditMocks.logAction).toHaveBeenCalledWith(
      expect.objectContaining({
        orgId: "org1",
        userId: "system:telegram-ingest",
      }),
      {
        action: "load.create.telegram",
        entityType: "Load",
        entityId: "load1",
        changes: {
          after: {
            loadNumber: "L1",
            vehicleCount: 1,
            needsReview: false,
            storedPages: 3,
          },
        },
        route: "telegram rate-con ingestion",
      },
      currentTx
    );
  });

  it("writes ONE Document row PER page, all loadId-linked, all kind 'ratecon'", async () => {
    await ingestAlbum(members, "s", "org1");
    expect(createDocCalls).toHaveLength(3);
    for (const d of createDocCalls) {
      expect(d.loadId).toBe("load1");
      expect(d.kind).toBe("ratecon");
      expect(d.source).toBe("telegram");
    }
    // Each page its OWN key + sha256.
    expect(createDocCalls.map((d) => d.key)).toEqual([
      "documents/org1/2026/07/p1.jpg",
      "documents/org1/2026/07/p2.jpg",
      "documents/org1/2026/07/p3.png",
    ]);
    expect(createDocCalls[0].sha256).toBe(sha256Hex(members[0].buffer));
    expect(createDocCalls[2].sha256).toBe(sha256Hex(members[2].buffer));
  });

  it("stamps the parse snapshot on the FIRST page ONLY (one comparand per album)", async () => {
    await ingestAlbum(members, "s", "org1");
    // page 1 carries parsedData + a non-null parsedGrossCents → the sole comparand.
    expect(createDocCalls[0].parsedData).toEqual(PARSE_RESULT);
    expect(createDocCalls[0].parsedGrossCents).toBe(120000);
    // pages 2..N carry NO snapshot → parsedGrossCents null-by-omission → not comparands.
    expect("parsedData" in createDocCalls[1]).toBe(false);
    expect("parsedData" in createDocCalls[2]).toBe(false);
    expect(createDocCalls[1].parsedGrossCents).toBeUndefined();
  });

  it("sets Load.sourceDocumentKey to the FIRST page's key (compat)", async () => {
    await ingestAlbum(members, "s", "org1");
    expect(loadCreateArg!.data.sourceDocumentKey).toBe("documents/org1/2026/07/p1.jpg");
  });

  it("sets Load.contentHash to albumContentHash(sorted member byte-hashes)", async () => {
    await ingestAlbum(members, "s", "org1");
    const expected = albumContentHash(members.map((m) => sha256Hex(m.buffer)));
    expect(loadCreateArg!.data.contentHash).toBe(expected);
  });

  it("stamps IngestionLog.documentId with the FIRST page's Document id", async () => {
    await ingestAlbum(members, "s", "org1");
    const logArg = currentTx.ingestionLog.create.mock.calls[0][0] as { data: { documentId: string } };
    expect(logArg.data.documentId).toBe("doc1");
  });

  it("album contentHash is order-INDEPENDENT (re-forward in any order dedups)", async () => {
    await ingestAlbum(members, "s", "org1");
    const forwardHash = loadCreateArg!.data.contentHash;
    vi.clearAllMocks();
    createDocCalls = [];
    createDocumentRow.mockImplementation(async (_t: unknown, i: Record<string, unknown>) => {
      createDocCalls.push(i);
      return { id: `doc${createDocCalls.length}` };
    });
    parseDocumentImages.mockResolvedValue(PARSE_RESULT);
    uploadDocumentBytes.mockImplementation(async (bytes: Buffer, opts: { filename: string }) => ({
      key: `k/${opts.filename}`, sha256: sha256Hex(bytes), sizeBytes: bytes.length,
    }));
    currentTx.load.create = vi.fn(async (arg: { data: Record<string, unknown> }) => {
      loadCreateArg = arg;
      return { id: "load2", loadNumber: "L1", customerName: "Acme", financials: { grossRate: 120000 } };
    });
    const reordered = [members[2], members[0], members[1]];
    await ingestAlbum(reordered, "s", "org1");
    expect(loadCreateArg!.data.contentHash).toBe(forwardHash);
  });

  it("throws on an empty album (worker never claims one)", async () => {
    await expect(ingestAlbum([], "s", "org1")).rejects.toThrow(/empty album/i);
  });

  it("accepts two 6MB photos because the contract is 10MB per page, not per album", async () => {
    const largeMembers: AlbumMember[] = [1, 2].map((page) => {
      const buffer = Buffer.alloc(6 * 1024 * 1024, page);
      return {
        base64: buffer.toString("base64"),
        buffer,
        mimeType: "image/jpeg",
        filename: `large-${page}.jpg`,
      };
    });
    parseDocumentImages.mockResolvedValue(PARSE_RESULT);
    uploadDocumentBytes.mockResolvedValue(null);

    await expect(ingestAlbum(largeMembers, "s", "org1")).resolves.toMatchObject({
      loadId: "load1",
    });
    expect(parseDocumentImages).toHaveBeenCalledTimes(1);
  });

  it("rejects more than four album pages before provider or persistence work", async () => {
    const tooMany = Array.from({ length: 5 }, (_, index) => ({
      base64: "eA==",
      buffer: Buffer.from("x"),
      mimeType: "image/jpeg",
      filename: `p${index + 1}.jpg`,
    }));

    await expect(ingestAlbum(tooMany, "s", "org1")).rejects.toThrow(/at most 4 pages/i);
    expect(parseDocumentImages).not.toHaveBeenCalled();
    expect(currentTx.load.create).not.toHaveBeenCalled();
  });
});

describe("ingestDocument — single-photo REGRESSION (unchanged rows)", () => {
  const buffer = Buffer.from("single-rate-con-bytes");

  beforeEach(() => {
    parseDocument.mockResolvedValue(PARSE_RESULT);
    uploadDocumentBytes.mockResolvedValue({
      key: "documents/org1/2026/07/rc.jpg",
      sha256: sha256Hex(buffer),
      sizeBytes: buffer.length,
    });
  });

  it("parses via the single-image path, NOT the album path", async () => {
    await ingestDocument("B64", buffer, "image/jpeg", "rc.jpg", "src", "org1");
    expect(parseDocument).toHaveBeenCalledTimes(1);
    expect(parseDocumentImages).not.toHaveBeenCalled();
  });

  it("never persists an explicit no-candidate/manual-entry parse stub", async () => {
    parseDocument.mockResolvedValue({
      needsReview: true,
      parseQuality: {
        version: 1,
        status: "needs_review",
        score: 0,
        maxScore: 18,
        issueCodes: ["EMPTY_EXTRACTION", "EXTRACTOR_UNAVAILABLE"],
        candidateCount: 0,
        fallbackAttempted: true,
      },
    });

    await expect(
      ingestDocument("B64", buffer, "image/jpeg", "rc.jpg", "src", "org1")
    ).rejects.toBeInstanceOf(PermanentIngestionInputError);
    expect(verifyParsedClaims).not.toHaveBeenCalled();
    expect(uploadDocumentBytes).not.toHaveBeenCalled();
    expect(currentTx.load.create).not.toHaveBeenCalled();
  });

  it("never persists schema-valid provider replies that contain no meaningful facts", async () => {
    parseDocument.mockResolvedValue({
      originSourceRole: null,
      destinationSourceRole: null,
      needsReview: true,
      parseQuality: {
        version: 1,
        status: "needs_review",
        score: 0,
        maxScore: 18,
        issueCodes: ["EMPTY_EXTRACTION"],
        candidateCount: 2,
        fallbackAttempted: true,
      },
    });

    await expect(
      ingestDocument("B64", buffer, "image/jpeg", "rc.jpg", "src", "org1")
    ).rejects.toBeInstanceOf(PermanentIngestionInputError);
    expect(uploadDocumentBytes).not.toHaveBeenCalled();
    expect(currentTx.load.create).not.toHaveBeenCalled();
  });

  it("retries an autonomous upload when the provider key is temporarily unconfigured", async () => {
    parseDocument.mockResolvedValue({
      needsReview: true,
      parseProvenance: {
        provider: "openrouter",
        model: "google/gemini-3-flash-preview",
        requestIds: [],
        readCount: 0,
        failureReasons: ["unconfigured"],
      },
      parseQuality: {
        version: 1,
        status: "needs_review",
        score: 0,
        maxScore: 18,
        issueCodes: ["EMPTY_EXTRACTION", "EXTRACTOR_UNAVAILABLE"],
        candidateCount: 0,
        fallbackAttempted: true,
      },
    });

    await expect(
      ingestDocument("B64", buffer, "image/jpeg", "rc.jpg", "src", "org1")
    ).rejects.toMatchObject({
      name: "DocumentIntelligenceUnavailableError",
      reasons: ["unconfigured"],
    });
    expect(uploadDocumentBytes).not.toHaveBeenCalled();
    expect(currentTx.load.create).not.toHaveBeenCalled();
  });

  it("retries an empty autonomous parse when an independent read timed out", async () => {
    parseDocument.mockResolvedValue({
      needsReview: true,
      parseProvenance: {
        provider: "openrouter",
        model: "google/gemini-3-flash-preview",
        requestIds: ["request-empty"],
        readCount: 1,
        failureReasons: ["timeout"],
      },
      parseQuality: {
        version: 1,
        status: "needs_review",
        score: 0,
        maxScore: 18,
        issueCodes: ["EMPTY_EXTRACTION", "EXTRACTOR_UNAVAILABLE"],
        candidateCount: 1,
        fallbackAttempted: true,
      },
    });

    await expect(
      ingestDocument("B64", buffer, "image/jpeg", "rc.jpg", "src", "org1")
    ).rejects.toMatchObject({
      name: "DocumentIntelligenceUnavailableError",
      reasons: ["timeout"],
    });
    expect(uploadDocumentBytes).not.toHaveBeenCalled();
    expect(currentTx.load.create).not.toHaveBeenCalled();
  });

  it("writes exactly ONE Load + ONE Document, snapshot present, contentHash = raw byte hash", async () => {
    const out = await ingestDocument("B64", buffer, "image/jpeg", "rc.jpg", "src", "org1");
    expect(out.loadId).toBe("load1");
    expect(currentTx.load.create).toHaveBeenCalledTimes(1);
    expect(createDocCalls).toHaveLength(1);
    expect(createDocCalls[0].parsedData).toEqual(PARSE_RESULT);
    expect(createDocCalls[0].parsedGrossCents).toBe(120000);
    expect(createDocCalls[0].kind).toBe("ratecon");
    // Single path: contentHash is the RAW byte sha256 (NOT albumContentHash).
    expect(loadCreateArg!.data.contentHash).toBe(sha256Hex(buffer));
    expect(loadCreateArg!.data.sourceDocumentKey).toBe("documents/org1/2026/07/rc.jpg");
  });

  it("still creates the load when R2 storage is OFF (no Document row, contentHash from bytes)", async () => {
    uploadDocumentBytes.mockResolvedValue(null);
    const out = await ingestDocument("B64", buffer, "image/jpeg", "rc.jpg", "src", "org1");
    expect(out.loadId).toBe("load1");
    expect(createDocCalls).toHaveLength(0); // no upload → no Document row (today's semantics)
    expect(loadCreateArg!.data.contentHash).toBe(sha256Hex(buffer));
    expect(loadCreateArg!.data.sourceDocumentKey).toBeNull();
    const logArg = currentTx.ingestionLog.create.mock.calls[0][0] as { data: { documentId: string | null } };
    expect(logArg.data.documentId).toBeNull();
  });

  it("preserves an autonomous load but flags human review when block mode is exceeded", async () => {
    evaluateCustomerCreditForLoadTx.mockResolvedValueOnce({
      customerId: "cust1",
      limitCents: 100_000,
      exposureCents: 90_000,
      mode: "block",
      asOf: "2026-09-01T12:00:00.000Z",
      verdict: "block",
      overByCents: 110_000,
    });

    const out = await ingestDocument("B64", buffer, "image/jpeg", "rc.jpg", "src", "org1");

    expect(out).toEqual({ loadId: "load1", needsReview: true });
    expect(loadCreateArg!.data.needsReview).toBe(true);
    expect(createDocCalls[0].needsReview).toBe(true);
    expect(auditMocks.logAction).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        changes: {
          after: expect.objectContaining({
            needsReview: true,
            creditLimit: expect.objectContaining({ verdict: "block" }),
          }),
        },
      }),
      currentTx,
    );
  });
});

describe("ingest — v1.2 LOCAL verification wiring", () => {
  const buffer = Buffer.from("single-rate-con-bytes");
  beforeEach(() => {
    parseDocument.mockResolvedValue(PARSE_RESULT);
    uploadDocumentBytes.mockResolvedValue({
      key: "documents/org1/2026/07/rc.jpg",
      sha256: sha256Hex(buffer),
      sizeBytes: buffer.length,
    });
  });

  it("runs verification on the single-doc path and STAMPS the snapshot on the Document", async () => {
    const snap = { grossConfirmed: true, vinConfirmed: null, method: "pdf-text", checkedAt: "2026-07-15T12:00:00.000Z" };
    verifyParsedClaims.mockResolvedValue(snap);
    await ingestDocument("B64", buffer, "application/pdf", "rc.pdf", "src", "org1");
    expect(verifyParsedClaims).toHaveBeenCalledTimes(1);
    // Claims threaded from the parse: gross cents via money boundary, VIN from parse.
    expect(verifyParsedClaims.mock.calls[0][0]).toMatchObject({ mime: "application/pdf", claims: { grossCents: 120000, vin: "1HG" } });
    expect(createDocCalls[0].verification).toEqual(snap);
  });

  it("an EXPLICIT gross=false folds needsReview on BOTH the Load and the Document", async () => {
    verifyParsedClaims.mockResolvedValue({ grossConfirmed: false, vinConfirmed: null, method: "pdf-text", checkedAt: "x" });
    await ingestDocument("B64", buffer, "application/pdf", "rc.pdf", "src", "org1");
    expect(loadCreateArg!.data.needsReview).toBe(true);
    expect(createDocCalls[0].needsReview).toBe(true);
    expect(currentTx.ingestionLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ status: "NeedsReview" }),
    });
  });

  it("a NULL verification (couldn't check) NEVER flags needsReview (under-flag)", async () => {
    // Default NULL_SNAPSHOT; PARSE_RESULT has a positive gross so grossCents!==0.
    await ingestDocument("B64", buffer, "application/pdf", "rc.pdf", "src", "org1");
    expect(loadCreateArg!.data.needsReview).toBeUndefined(); // only set when true
    expect(createDocCalls[0].needsReview).toBe(false);
    expect(currentTx.ingestionLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ status: "Processed" }),
    });
  });

  it("an AI-only image verification keeps the autonomous load in human review", async () => {
    verifyParsedClaims.mockResolvedValue({
      grossConfirmed: null,
      vinConfirmed: null,
      method: "image-ocr",
      reviewRequired: true,
      reviewReason: "AI_SELF_CORROBORATION",
      checkedAt: "x",
    });

    await ingestDocument("B64", buffer, "image/jpeg", "rc.jpg", "src", "org1");

    expect(loadCreateArg!.data.needsReview).toBe(true);
    expect(createDocCalls[0].needsReview).toBe(true);
    expect(currentTx.ingestionLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ status: "NeedsReview" }),
    });
  });

  it("ingest SURVIVES a verification reader THROW (best-effort — never blocks the load)", async () => {
    verifyParsedClaims.mockRejectedValue(new Error("reader exploded"));
    // safeVerify swallows the throw → null snapshot; the load STILL lands, unflagged.
    const out = await ingestDocument("B64", buffer, "application/pdf", "rc.pdf", "src", "org1");
    expect(out.loadId).toBe("load1");
    expect(createDocCalls).toHaveLength(1);
    // A null verification (from the swallowed throw) is not stamped and flags nothing.
    expect("verification" in createDocCalls[0]).toBe(false);
    expect(createDocCalls[0].needsReview).toBe(false);
    expect(loadCreateArg!.data.needsReview).toBeUndefined();
  });

  it("the album path runs verifyParsedClaimsAlbum over ALL pages and stamps page 1", async () => {
    const members: AlbumMember[] = [
      { base64: "P1", buffer: Buffer.from("a"), mimeType: "image/jpeg", filename: "p1.jpg" },
      { base64: "P2", buffer: Buffer.from("b"), mimeType: "image/png", filename: "p2.png" },
    ];
    parseDocumentImages.mockResolvedValue(PARSE_RESULT);
    uploadDocumentBytes.mockImplementation(async (bytes: Buffer, opts: { filename: string }) => ({
      key: `k/${opts.filename}`, sha256: sha256Hex(bytes), sizeBytes: bytes.length,
    }));
    const snap = { grossConfirmed: true, vinConfirmed: true, method: "image-ocr", checkedAt: "x" };
    verifyParsedClaimsAlbum.mockResolvedValue(snap);
    await ingestAlbum(members, "s", "org1");
    expect(verifyParsedClaimsAlbum).toHaveBeenCalledTimes(1);
    // All pages passed to the album verifier.
    expect(verifyParsedClaimsAlbum.mock.calls[0][0].pages).toHaveLength(2);
    // Snapshot stamped on the FIRST stored page only (one comparand per album).
    expect(createDocCalls[0].verification).toEqual(snap);
    expect("verification" in createDocCalls[1]).toBe(false);
  });
});
