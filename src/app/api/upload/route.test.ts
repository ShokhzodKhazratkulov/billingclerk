import { vi, describe, it, expect, beforeEach } from "vitest";

/**
 * /api/upload — v1.2 LOCAL verification wiring on the web ratecon-upload surface.
 * Pins: after the parse, verifyParsedClaims runs; its snapshot is stamped on the
 * Document row (loadId still NULL — the load is saved later); an explicit gross/VIN
 * `false` folds into the Document's needsReview; a null verification flags nothing.
 *
 * requireOrgSession + rate-limit + storage + parse + documents helpers are mocked;
 * withOrg runs the callback against a controllable tx (documents-route test pattern).
 */
const session = { orgId: "org1", role: "admin", email: "a@t.com", userId: "u1" };
const logAction = vi.hoisted(() =>
  vi.fn<(...args: unknown[]) => Promise<void>>(async () => {})
);
const cleanupUploadedDocument = vi.hoisted(() =>
  vi.fn<(...args: unknown[]) => Promise<boolean>>(async () => true)
);
vi.mock("@/lib/require-auth", () => ({ requireOrgSession: vi.fn(async () => session) }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));
vi.mock("@/lib/audit", () => ({ logAction }));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: vi.fn(async () => ({ ok: true })),
  rateLimitedResponse: vi.fn(),
}));

let lastCreateInput: Record<string, unknown> | null = null;
vi.mock("@/lib/documents", () => ({
  cleanupUploadedDocument: (...args: unknown[]) => cleanupUploadedDocument(...args),
  uploadDocumentBytes: vi.fn(async (bytes: Buffer, opts: { orgId: string; filename?: string }) => ({
    key: `documents/${opts.orgId}/2026/07/uuid-${opts.filename}`,
    sha256: "abc",
    sizeBytes: bytes.length,
  })),
  createDocumentRow: vi.fn(async (_tx: unknown, input: Record<string, unknown>) => {
    lastCreateInput = input;
    return { id: "newdoc" };
  }),
  parsedGrossCentsOrNull: vi.fn((v: unknown) => {
    const n = typeof v === "number" ? v : typeof v === "string" ? parseFloat(v) : NaN;
    return Number.isFinite(n) && n > 0 ? Math.round(n * 100) : null;
  }),
}));

let parseResult: Record<string, unknown> = { grossRate: 1200, vin: "1HGCM82633A004352", needsReview: false };
let parseError: Error | null = null;
vi.mock("@/lib/ai/parse-document", () => ({
  parseDocument: vi.fn(async () => {
    if (parseError) throw parseError;
    return parseResult;
  }),
}));

let verifySnapshot: Record<string, unknown> = { grossConfirmed: true, vinConfirmed: null, method: "pdf-text", checkedAt: "x" };
const verifyParsedClaimsSpy = vi.fn<(...a: unknown[]) => Promise<Record<string, unknown>>>(async () => verifySnapshot);
vi.mock("@/lib/verification/verify-parse", () => ({
  verifyParsedClaims: (...a: unknown[]) => verifyParsedClaimsSpy(...a),
  verificationRequiresReview: (value: Record<string, unknown> | null) =>
    value != null && (
      value.reviewRequired === true || value.grossConfirmed === false || value.vinConfirmed === false
    ),
}));

vi.mock("@/lib/content-hash", () => ({ sha256Hex: vi.fn(() => "hash") }));

let currentTx: Record<string, unknown>;
let withOrgError: Error | null = null;
vi.mock("@/lib/with-org", () => ({
  withOrg: vi.fn(async (_o: string, fn: (tx: unknown) => unknown) => {
    if (withOrgError) throw withOrgError;
    return fn(currentTx);
  }),
}));

import { NextRequest } from "next/server";
import { POST } from "./route";

function fakeFile(name: string, type: string): File {
  return new File([new Uint8Array(64)], name, { type });
}
function postReq(file: File | null): NextRequest {
  const req = new NextRequest("http://x/api/upload", { method: "POST" });
  (req as unknown as { formData: () => Promise<FormData> }).formData = async () => {
    const fd = new FormData();
    if (file) fd.set("file", file);
    return fd;
  };
  return req;
}

beforeEach(() => {
  vi.clearAllMocks();
  lastCreateInput = null;
  parseResult = { grossRate: 1200, vin: "1HGCM82633A004352", needsReview: false };
  parseError = null;
  verifySnapshot = { grossConfirmed: true, vinConfirmed: null, method: "pdf-text", checkedAt: "x" };
  withOrgError = null;
  cleanupUploadedDocument.mockResolvedValue(true);
  currentTx = { ingestionLog: { create: vi.fn(async () => ({ id: "log1" })) } };
});

describe("POST /api/upload — v1.2 verification wiring", () => {
  it("runs verification after the parse and STAMPS the snapshot on the Document", async () => {
    const res = await POST(postReq(fakeFile("rate.pdf", "application/pdf")));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(verifyParsedClaimsSpy).toHaveBeenCalledTimes(1);
    expect(verifyParsedClaimsSpy.mock.calls[0][0]).toMatchObject({ mime: "application/pdf", claims: { grossCents: 120_000, vin: "1HGCM82633A004352" } });
    expect(lastCreateInput?.verification).toEqual(verifySnapshot);
    expect(lastCreateInput?.needsReview).toBe(false);
    expect(body).toMatchObject({
      success: true,
      message: "Sheet parsed and ready for review.",
      quality: { status: "ready", score: null, issueCodes: [] },
    });
    expect(currentTx.ingestionLog).toBeDefined();
    const ingestionCreate = (currentTx.ingestionLog as { create: ReturnType<typeof vi.fn> }).create;
    expect(ingestionCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({ status: "Processed" }),
    });
    expect(logAction).toHaveBeenCalledWith(
      session,
      expect.objectContaining({
        action: "document.webUpload.persist",
        entityType: "Document",
        entityId: "newdoc",
        route: "POST /api/upload",
      }),
      currentTx
    );
    const auditPayload = JSON.stringify(logAction.mock.calls[0]?.[1]);
    expect(auditPayload).not.toContain("rate.pdf");
    expect(auditPayload).not.toContain("1HGCM82633A004352");
    expect(auditPayload).not.toContain("documents/org1");
    expect(auditPayload).not.toContain("grossRate");
  });

  it("an EXPLICIT vin=false folds the Document's needsReview", async () => {
    verifySnapshot = { grossConfirmed: null, vinConfirmed: false, method: "pdf-text", checkedAt: "x" };
    const res = await POST(postReq(fakeFile("rate.pdf", "application/pdf")));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(lastCreateInput?.needsReview).toBe(true);
    expect(body).toMatchObject({
      message: "Sheet parsed, but some details need review before saving.",
      data: { needsReview: true },
      quality: {
        status: "needs_review",
        issueCodes: ["CLAIM_VERIFICATION_FAILED"],
      },
    });
    const ingestionCreate = (currentTx.ingestionLog as { create: ReturnType<typeof vi.fn> }).create;
    expect(ingestionCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({ status: "NeedsReview" }),
    });
  });

  it("a historical NULL verification without the AI-review flag keeps its prior behavior", async () => {
    verifySnapshot = { grossConfirmed: null, vinConfirmed: null, method: "image-ocr", checkedAt: "x" };
    const res = await POST(postReq(fakeFile("photo.png", "image/png")));
    expect(res.status).toBe(200);
    expect(lastCreateInput?.needsReview).toBe(false);
  });

  it("an AI-only image verification remains human-review required", async () => {
    verifySnapshot = {
      grossConfirmed: null,
      vinConfirmed: null,
      method: "image-ocr",
      reviewRequired: true,
      reviewReason: "AI_SELF_CORROBORATION",
      checkedAt: "x",
    };
    const res = await POST(postReq(fakeFile("photo.png", "image/png")));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(lastCreateInput?.needsReview).toBe(true);
    expect(body).toMatchObject({
      data: { needsReview: true },
      quality: {
        status: "needs_review",
        issueCodes: ["AI_VERIFICATION_REQUIRES_REVIEW"],
      },
    });
  });

  it("persists parser uncertainty as NeedsReview and exposes only sanitized quality codes", async () => {
    parseResult = {
      customerName: "PRIVATE BROKER",
      vin: "PRIVATE VIN",
      needsReview: true,
      parseQuality: {
        version: 1,
        status: "needs_review",
        score: 2,
        maxScore: 18,
        issueCodes: ["MISSING_ROUTE", "INVALID_VIN_FORMAT"],
        candidateCount: 2,
        fallbackAttempted: true,
      },
    };
    const res = await POST(postReq(fakeFile("private-rate.pdf", "application/pdf")));
    const body = await res.json();
    expect(body.quality).toEqual({
      status: "needs_review",
      score: 2,
      maxScore: 18,
      issueCodes: ["MISSING_ROUTE", "INVALID_VIN_FORMAT"],
    });
    const ingestionCreate = (currentTx.ingestionLog as { create: ReturnType<typeof vi.fn> }).create;
    expect(ingestionCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({ status: "NeedsReview" }),
    });

    const auditPayload = JSON.stringify(logAction.mock.calls[0]?.[1]);
    expect(auditPayload).toContain("MISSING_ROUTE");
    expect(auditPayload).not.toContain("PRIVATE BROKER");
    expect(auditPayload).not.toContain("PRIVATE VIN");
    expect(auditPayload.toLowerCase()).not.toContain("model");
    expect(auditPayload).not.toContain("candidateCount");
  });

  it("never returns an orphan storage key when the Document receipt transaction fails", async () => {
    withOrgError = new Error("database unavailable");
    const res = await POST(postReq(fakeFile("rate.pdf", "application/pdf")));
    const body = await res.json();
    expect(res.status).toBe(503);
    expect(body).toEqual({
      success: false,
      error: "The document was parsed, but its source receipt could not be recorded. Please upload it again.",
      documentKey: null,
    });
    expect(JSON.stringify(body)).not.toContain("documents/org1");
    expect(logAction).not.toHaveBeenCalled();
    expect(cleanupUploadedDocument).toHaveBeenCalledWith(
      expect.objectContaining({ sha256: "abc" }),
      "org1"
    );
  });

  it("captures a cleanup-required incident when compensating deletion fails", async () => {
    withOrgError = new Error("database unavailable");
    cleanupUploadedDocument.mockResolvedValue(false);
    const { captureError } = await import("@/lib/observe");
    const res = await POST(postReq(fakeFile("rate.pdf", "application/pdf")));
    expect(res.status).toBe(503);
    expect(captureError).toHaveBeenCalledWith(
      expect.any(Error),
      {
        scope: "api.upload.cleanup_required",
        extra: { orgId: "org1", sha256: "abc" },
      }
    );
  });

  it("removes the stored original when the parser fails before a Document receipt exists", async () => {
    parseError = new Error("provider unavailable");

    const res = await POST(postReq(fakeFile("rate.pdf", "application/pdf")));
    const body = await res.json();

    expect(res.status).toBe(500);
    expect(body).toEqual({
      error: "Failed to parse document. Try again, or enter the load manually.",
    });
    expect(cleanupUploadedDocument).toHaveBeenCalledWith(
      expect.objectContaining({ sha256: "abc" }),
      "org1"
    );
    expect(lastCreateInput).toBeNull();
  });
});
