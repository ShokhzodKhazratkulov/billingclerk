import { vi, describe, it, expect, beforeEach } from "vitest";

/**
 * /api/loads/[id]/documents — the D2 load-attach surface. Pins:
 *  - GET lists the load's Document rows (metadata only).
 *  - GET ?download= 302s to a presigned URL, guarded by isOrgNamespacedKey; an
 *    out-of-namespace key → 404 (IDOR guard), not a redirect.
 *  - POST rejects wrong-mime + oversized BEFORE any storage write; 404s when the
 *    load isn't this org's; on success writes a Document (source manual-attach,
 *    loadId set, uploadedById from session) with a server-derived key.
 *
 * withOrg runs the callback against a controllable per-scenario tx (loads route
 * pattern). uploadDocumentBytes is a spy (no real R2); storage helpers + audit
 * are stubbed. requireRole/requireOrgSession return a fixed session.
 */
const session = { orgId: "org1", role: "admin", email: "admin@t.com", userId: "u1" };

vi.mock("@/lib/require-role", () => ({ requireRole: vi.fn(async () => session) }));
vi.mock("@/lib/audit", () => ({ logAction: vi.fn(async () => {}) }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));

let uploadReturnsNull = false;
vi.mock("@/lib/documents", () => ({
  uploadDocumentBytes: vi.fn(async (bytes: Buffer, opts: { orgId: string; filename?: string }) =>
    uploadReturnsNull
      ? null
      : { key: `documents/${opts.orgId}/2026/07/uuid-${opts.filename}`, sha256: "abc", sizeBytes: bytes.length }
  ),
  // createDocumentRow is real-ish: capture the input and return an id.
  createDocumentRow: vi.fn(async (_tx: unknown, input: Record<string, unknown>) => {
    lastCreateInput = input;
    return { id: "newdoc" };
  }),
  // Real-ish: a positive dollar amount → cents; anything else → null (C-5).
  parsedGrossCentsOrNull: vi.fn((v: unknown) => {
    const n = typeof v === "number" ? v : typeof v === "string" ? parseFloat(v) : NaN;
    return Number.isFinite(n) && n > 0 ? Math.round(n * 100) : null;
  }),
}));

// v1.1: the manual-attach route now parses best-effort. `parseThrows` makes the
// parse fail (provider unavailable / credentials unset); `parseResult` is what a successful parse
// returns. The route MUST still land the Document row when the parse throws.
let parseThrows = false;
let parseResult: Record<string, unknown> = { grossRate: 1200, vin: "1HGCM82633A004352", needsReview: false };
vi.mock("@/lib/ai/parse-document", () => ({
  parseDocument: vi.fn(async () => {
    if (parseThrows) throw new Error("Gemini down");
    return parseResult;
  }),
}));

// v1.2: LOCAL verification — mocked so the route's ratecon-only wiring is asserted
// deterministically. `verifySnapshot` is what verifyParsedClaims returns when the route
// runs it (ratecon + parse landed); a call to the spy proves it ran at all.
let verifySnapshot: Record<string, unknown> = { grossConfirmed: true, vinConfirmed: null, method: "pdf-text", checkedAt: "x" };
const verifyParsedClaimsSpy = vi.fn<(...a: unknown[]) => Promise<Record<string, unknown>>>(async () => verifySnapshot);
vi.mock("@/lib/verification/verify-parse", () => ({
  verifyParsedClaims: (...a: unknown[]) => verifyParsedClaimsSpy(...a),
  verificationRequiresReview: (value: Record<string, unknown> | null) =>
    value != null && (
      value.reviewRequired === true || value.grossConfirmed === false || value.vinConfirmed === false
    ),
}));

// v1.1 (F3): the parse spends AI money, so the route now gates on the "upload"
// rate-limit bucket BEFORE parsing. When the limiter says no the route must 429
// and NEVER parse or write a row. The spy + its verdict-toggle are hoisted with
// the mock (vi.mock is hoisted above module-level lets), controlled per test.
const { checkRateLimitSpy, rlState } = vi.hoisted(() => ({
  checkRateLimitSpy: vi.fn(),
  rlState: { ok: true },
}));
vi.mock("@/lib/rate-limit", async () => {
  const { NextResponse } = await import("next/server");
  checkRateLimitSpy.mockImplementation(async () =>
    rlState.ok ? { ok: true } : { ok: false, retryAfterSeconds: 42 }
  );
  return {
    checkRateLimit: checkRateLimitSpy,
    rateLimitedResponse: (r: { retryAfterSeconds: number }) =>
      NextResponse.json({ error: "Too many requests." }, { status: 429, headers: { "Retry-After": String(r.retryAfterSeconds) } }),
  };
});

let storageConfigured = true;
vi.mock("@/lib/storage", () => ({
  isStorageConfigured: vi.fn(() => storageConfigured),
  getDocumentUrl: vi.fn(async (key: string) => `https://signed.example/${key}`),
  // Real-enough namespace guard: bare documents/${orgId}/ prefix (segment "").
  isOrgNamespacedKey: vi.fn((key: string | null | undefined, orgId: string) =>
    !!key && !key.includes("..") && key.startsWith(`documents/${orgId}/`)
  ),
}));

let currentTx: Record<string, unknown>;
vi.mock("@/lib/with-org", () => ({
  withOrg: vi.fn(async (_o: string, fn: (tx: unknown) => unknown) => fn({
    load: { findFirst: vi.fn(async () => ({ id: "load1" })) }, ...currentTx,
  })),
}));

import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/require-role";
import { withOrg } from "@/lib/with-org";
import { parseDocument } from "@/lib/ai/parse-document";
import { getDocumentUrl } from "@/lib/storage";
import { GET, POST } from "./route";

const parseDocumentMock = vi.mocked(parseDocument);

let lastCreateInput: Record<string, unknown> | null = null;

/** A real File (Blob-backed) so FormData.get("file") returns a File, not a
 *  stringified stand-in. `size`/`type` come from the File itself; the route reads
 *  file.type/file.size/file.name + arrayBuffer(). We pad the bytes to `size`. */
function fakeFile(name: string, type: string, size: number): File {
  // Cap the actual allocation for the oversized case (we only need file.size to
  // read as large; the route rejects on file.size before ever reading bytes).
  const alloc = Math.min(size, 1024);
  const file = new File([new Uint8Array(alloc)], name, { type });
  // Override size for the oversized test (a real 11MB allocation is wasteful).
  Object.defineProperty(file, "size", { value: size });
  return file;
}

/** A request whose formData() yields a fixed { file, kind? }. `kind` drives the v1.2
 *  ratecon-only verification gate (parseDocumentKind: absent/unknown → "evidence"). */
function postReq(file: File | null, kind?: string): NextRequest {
  const req = new NextRequest("http://x/api/loads/load1/documents", { method: "POST" });
  // Override formData() — constructing a real multipart body in the test env is
  // brittle; the route only reads formData().get("file") + formData().get("kind").
  (req as unknown as { formData: () => Promise<FormData> }).formData = async () => {
    const fd = new FormData();
    if (file) fd.set("file", file);
    if (kind) fd.set("kind", kind);
    return fd;
  };
  return req;
}

const params = (id = "load1") => Promise.resolve({ id });

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(requireRole).mockResolvedValue(session);
  uploadReturnsNull = false;
  storageConfigured = true;
  lastCreateInput = null;
  parseThrows = false;
  rlState.ok = true;
  // clearAllMocks wipes the implementation set in the mock factory — restore it.
  checkRateLimitSpy.mockImplementation(async () =>
    rlState.ok ? { ok: true } : { ok: false, retryAfterSeconds: 42 }
  );
  parseResult = { grossRate: 1200, vin: "1HGCM82633A004352", needsReview: false };
  verifySnapshot = { grossConfirmed: true, vinConfirmed: null, method: "pdf-text", checkedAt: "x" };
});

describe("GET /api/loads/[id]/documents — list", () => {
  it.each(["", "?download=d1", "?download=d1&format=json"])("refuses driver access before document lookup: %s", async (query) => {
    vi.mocked(requireRole).mockImplementationOnce(async (roles) => {
      expect(roles).toEqual(["admin", "dispatcher", "accountant", "readonly"]);
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    });
    const res = await GET(new NextRequest(`http://x/api/loads/load1/documents${query}`), { params: params() });
    expect(res.status).toBe(403);
    expect(withOrg).not.toHaveBeenCalled();
    expect(getDocumentUrl).not.toHaveBeenCalled();
  });

  it.each(["", "?download=d1&format=json"])("returns 404 for loads outside this workspace: %s", async (query) => {
    const findFirst = vi.fn(async () => null);
    const findMany = vi.fn();
    currentTx = { load: { findFirst }, document: { findMany } };
    const res = await GET(new NextRequest(`http://x/api/loads/load1/documents${query}`), { params: params() });
    expect(res.status).toBe(404);
    expect(findFirst).toHaveBeenCalledWith({ where: { id: "load1", orgId: "org1" }, select: { id: true } });
    expect(findMany).not.toHaveBeenCalled();
    expect(getDocumentUrl).not.toHaveBeenCalled();
  });

  it("returns the load's documents (metadata only)", async () => {
    currentTx = {
      document: {
        findMany: vi.fn(async () => [
          { id: "d1", filename: "rate.pdf", source: "manual-attach", mime: "application/pdf", sizeBytes: 123, createdAt: new Date() },
        ]),
      },
    };
    const res = await GET(new NextRequest("http://x/api/loads/load1/documents"), { params: params() });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.documents).toHaveLength(1);
    expect(body.documents[0].filename).toBe("rate.pdf");
  });
});

describe("GET ?download= — presigned redirect + IDOR guard", () => {
  it("returns uncached native JSON only after the same load/org and pointer checks", async () => {
    const findFirst = vi.fn(async () => ({ key: "documents/org1/native.pdf" }));
    currentTx = { document: { findFirst } };
    const res = await GET(new NextRequest("http://x/api/loads/load1/documents?download=d1&format=json"), { params: params() });
    expect(res.status).toBe(200);
    expect(res.headers.get("location")).toBeNull();
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    expect(await res.json()).toEqual({ url: "https://signed.example/documents/org1/native.pdf" });
    expect(findFirst).toHaveBeenCalledWith({ where: { id: "d1", orgId: "org1", loadId: "load1" }, select: { key: true } });
    expect(getDocumentUrl).toHaveBeenCalledWith("documents/org1/native.pdf", 300);
  });

  it("refuses cross-tenant pointers in JSON mode without signing them", async () => {
    currentTx = { document: { findFirst: vi.fn(async () => ({ key: "documents/other-org/native.pdf" })) } };
    const res = await GET(new NextRequest("http://x/api/loads/load1/documents?download=d1&format=json"), { params: params() });
    expect(res.status).toBe(404);
    expect(getDocumentUrl).not.toHaveBeenCalled();
  });

  it.each(["http://storage.example/file.pdf", "https://user:password@storage.example/file.pdf"])("refuses unsafe native target %s", async (url) => {
    currentTx = { document: { findFirst: vi.fn(async () => ({ key: "documents/org1/native.pdf" })) } };
    vi.mocked(getDocumentUrl).mockResolvedValueOnce(url);
    const res = await GET(new NextRequest("http://x/api/loads/load1/documents?download=d1&format=json"), { params: params() });
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "Failed to load documents" });
  });

  it("302-redirects to a presigned URL for an in-namespace key", async () => {
    currentTx = {
      document: { findFirst: vi.fn(async () => ({ key: "documents/org1/2026/07/uuid-rate.pdf" })) },
    };
    const res = await GET(
      new NextRequest("http://x/api/loads/load1/documents?download=d1"),
      { params: params() }
    );
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toContain("signed.example");
  });

  it("404s an out-of-namespace key (IDOR guard) — no redirect", async () => {
    currentTx = {
      document: { findFirst: vi.fn(async () => ({ key: "documents/other-org/2026/07/x.pdf" })) },
    };
    const res = await GET(
      new NextRequest("http://x/api/loads/load1/documents?download=d1"),
      { params: params() }
    );
    expect(res.status).toBe(404);
  });

  it("404s when the doc isn't found for this load/org", async () => {
    currentTx = { document: { findFirst: vi.fn(async () => null) } };
    const res = await GET(
      new NextRequest("http://x/api/loads/load1/documents?download=d1"),
      { params: params() }
    );
    expect(res.status).toBe(404);
  });
});

describe("POST — attach a document", () => {
  it("rejects a non-whitelisted mime BEFORE any storage write (400)", async () => {
    currentTx = { load: { findFirst: vi.fn() } };
    const res = await POST(postReq(fakeFile("notes.txt", "text/plain", 100)), { params: params() });
    expect(res.status).toBe(400);
  });

  it("rejects an oversized file (400)", async () => {
    currentTx = { load: { findFirst: vi.fn() } };
    const res = await POST(postReq(fakeFile("big.pdf", "application/pdf", 11 * 1024 * 1024)), { params: params() });
    expect(res.status).toBe(400);
  });

  it("400s when no file is provided", async () => {
    currentTx = { load: { findFirst: vi.fn() } };
    const res = await POST(postReq(null), { params: params() });
    expect(res.status).toBe(400);
  });

  it("503s when storage is off", async () => {
    storageConfigured = false;
    currentTx = { load: { findFirst: vi.fn() } };
    const res = await POST(postReq(fakeFile("rate.pdf", "application/pdf", 100)), { params: params() });
    expect(res.status).toBe(503);
  });

  it("404s when the load isn't this org's (no storage write)", async () => {
    currentTx = { load: { findFirst: vi.fn(async () => null) } };
    const res = await POST(postReq(fakeFile("rate.pdf", "application/pdf", 100)), { params: params() });
    expect(res.status).toBe(404);
  });

  it("on success writes a Document (source manual-attach, loadId + uploadedById set, server-derived key)", async () => {
    currentTx = { load: { findFirst: vi.fn(async () => ({ id: "load1" })) } };
    const res = await POST(postReq(fakeFile("rate.pdf", "application/pdf", 100)), { params: params() });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.id).toBe("newdoc");
    // The client sent NO key — the server derived it via uploadDocumentBytes.
    expect(lastCreateInput).toMatchObject({
      source: "manual-attach",
      loadId: "load1",
      uploadedById: "u1",
      key: "documents/org1/2026/07/uuid-rate.pdf",
    });
  });

  it("500s when the storage write fails (no Document row for a missing file)", async () => {
    uploadReturnsNull = true;
    currentTx = { load: { findFirst: vi.fn(async () => ({ id: "load1" })) } };
    const res = await POST(postReq(fakeFile("rate.pdf", "application/pdf", 100)), { params: params() });
    expect(res.status).toBe(500);
    expect(lastCreateInput).toBeNull();
  });

  // ── v1.1: parse at manual attach ───────────────────────────────────────────
  it("parses the file and STAMPS the snapshot on the Document row (parsed:true)", async () => {
    parseResult = { grossRate: 1200, vin: "1HGCM82633A004352", needsReview: false };
    currentTx = { load: { findFirst: vi.fn(async () => ({ id: "load1" })) } };
    const res = await POST(postReq(fakeFile("rate.pdf", "application/pdf", 100)), { params: params() });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.parsed).toBe(true);
    // The snapshot fields are stamped: parsedData (the raw parse), parsedGrossCents
    // (via parsedGrossCentsOrNull → 1200 dollars = 120000 cents), needsReview.
    expect(lastCreateInput).toMatchObject({
      source: "manual-attach",
      parsedGrossCents: 120_000,
      needsReview: false,
    });
    expect(lastCreateInput?.parsedData).toMatchObject({ vin: "1HGCM82633A004352" });
  });

  it("carries the parse's needsReview flag onto the row", async () => {
    parseResult = { grossRate: 500, needsReview: true };
    const updateMany = vi.fn(async () => ({ count: 1 }));
    currentTx = { load: { findFirst: vi.fn(async () => ({ id: "load1" })), updateMany } };
    const res = await POST(postReq(fakeFile("rate.pdf", "application/pdf", 100)), { params: params() });
    expect(res.status).toBe(201);
    expect(lastCreateInput).toMatchObject({ needsReview: true, parsedGrossCents: 50_000 });
    expect(updateMany).toHaveBeenCalledWith({
      where: { id: "load1", orgId: "org1", needsReview: false },
      data: { needsReview: true },
    });
  });

  it("a ratecon parse failure still lands storage but flags Document + Load for review", async () => {
    parseThrows = true;
    const updateMany = vi.fn(async () => ({ count: 1 }));
    currentTx = {
      load: { findFirst: vi.fn(async () => ({ id: "load1", orderId: null })), updateMany },
    };
    const res = await POST(postReq(fakeFile("rate.pdf", "application/pdf", 100), "ratecon"), { params: params() });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.id).toBe("newdoc");
    expect(body.parsed).toBe(false);
    expect(body.needsReview).toBe(true);
    // Storage remains available, but the failed source is never represented as
    // a clean/unreviewed ratecon.
    expect(lastCreateInput).not.toBeNull();
    expect(lastCreateInput).not.toHaveProperty("parsedData");
    expect(lastCreateInput).not.toHaveProperty("parsedGrossCents");
    expect(lastCreateInput).toMatchObject({ kind: "ratecon", needsReview: true });
    expect(updateMany).toHaveBeenCalledWith({
      where: { id: "load1", orgId: "org1", needsReview: false },
      data: { needsReview: true },
    });
  });

  it("an evidence-document parse failure keeps storage-only semantics", async () => {
    parseThrows = true;
    const updateMany = vi.fn(async () => ({ count: 1 }));
    currentTx = { load: { findFirst: vi.fn(async () => ({ id: "load1" })), updateMany } };

    const res = await POST(postReq(fakeFile("pod.pdf", "application/pdf", 100), "evidence"), { params: params() });
    const body = await res.json();

    expect(res.status).toBe(201);
    expect(body).toMatchObject({ id: "newdoc", parsed: false, needsReview: false });
    expect(lastCreateInput).toMatchObject({ kind: "evidence", needsReview: false });
    expect(updateMany).not.toHaveBeenCalled();
  });

  it("a parse whose gross is absent/unusable → parsed:true but parsedGrossCents NULL (C-5)", async () => {
    parseResult = { grossRate: null, vin: "1HGCM82633A004352", needsReview: false };
    currentTx = { load: { findFirst: vi.fn(async () => ({ id: "load1" })) } };
    const res = await POST(postReq(fakeFile("rate.pdf", "application/pdf", 100)), { params: params() });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.parsed).toBe(true);
    expect(lastCreateInput).toMatchObject({ parsedGrossCents: null });
  });

  // ── v1.1 (F3): the parse spends AI money — gate on the "upload" rate-limit bucket ──
  it("checks the 'upload' rate-limit bucket keyed by orgId before parsing", async () => {
    currentTx = { load: { findFirst: vi.fn(async () => ({ id: "load1" })) } };
    await POST(postReq(fakeFile("rate.pdf", "application/pdf", 100)), { params: params() });
    expect(checkRateLimitSpy).toHaveBeenCalledWith("upload", "org1");
  });

  it("429s when the rate limit is exceeded — NO parse, NO document row written", async () => {
    rlState.ok = false;
    currentTx = { load: { findFirst: vi.fn(async () => ({ id: "load1" })) } };
    const res = await POST(postReq(fakeFile("rate.pdf", "application/pdf", 100)), { params: params() });
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("42");
    // The AI spend was throttled: the parser never ran and no row landed.
    expect(parseDocumentMock).not.toHaveBeenCalled();
    expect(lastCreateInput).toBeNull();
  });

  // ── v1.2: LOCAL verification (RATECON only) ─────────────────────────────────
  it("a RATECON attach runs verification and STAMPS the snapshot on the Document", async () => {
    currentTx = { load: { findFirst: vi.fn(async () => ({ id: "load1" })), updateMany: vi.fn(async () => ({ count: 0 })) } };
    const res = await POST(postReq(fakeFile("rate.pdf", "application/pdf", 100), "ratecon"), { params: params() });
    expect(res.status).toBe(201);
    expect(verifyParsedClaimsSpy).toHaveBeenCalledTimes(1);
    // Claims threaded from the parse (gross via money boundary, VIN from parse).
    expect(verifyParsedClaimsSpy.mock.calls[0][0]).toMatchObject({ mime: "application/pdf", claims: { grossCents: 120_000, vin: "1HGCM82633A004352" } });
    expect(lastCreateInput?.verification).toEqual(verifySnapshot);
  });

  it("an EVIDENCE attach SKIPS verification entirely (never a comparand — F1)", async () => {
    currentTx = { load: { findFirst: vi.fn(async () => ({ id: "load1" })), updateMany: vi.fn(async () => ({ count: 0 })) } };
    // kind omitted → parseDocumentKind defaults to "evidence".
    const res = await POST(postReq(fakeFile("pod.pdf", "application/pdf", 100)), { params: params() });
    expect(res.status).toBe(201);
    expect(verifyParsedClaimsSpy).not.toHaveBeenCalled();
    expect(lastCreateInput).not.toHaveProperty("verification");
  });

  it("a RATECON whose gross is UNCONFIRMED (false) flips the Load's needsReview + Document needsReview", async () => {
    verifySnapshot = { grossConfirmed: false, vinConfirmed: null, method: "pdf-text", checkedAt: "x" };
    const updateMany = vi.fn<(...a: unknown[]) => Promise<{ count: number }>>(async () => ({ count: 1 }));
    currentTx = { load: { findFirst: vi.fn(async () => ({ id: "load1" })), updateMany } };
    const res = await POST(postReq(fakeFile("rate.pdf", "application/pdf", 100), "ratecon"), { params: params() });
    expect(res.status).toBe(201);
    // Document needsReview folds the explicit-false.
    expect(lastCreateInput?.needsReview).toBe(true);
    // Load.needsReview is flipped via a guarded updateMany (false→true only).
    expect(updateMany).toHaveBeenCalledTimes(1);
    expect(updateMany.mock.calls[0][0]).toMatchObject({ where: { id: "load1", orgId: "org1", needsReview: false }, data: { needsReview: true } });
  });

  it("a historical NULL verification without the AI-review flag does not flip the Load", async () => {
    verifySnapshot = { grossConfirmed: null, vinConfirmed: null, method: "image-ocr", checkedAt: "x" };
    const updateMany = vi.fn(async () => ({ count: 0 }));
    currentTx = { load: { findFirst: vi.fn(async () => ({ id: "load1" })), updateMany } };
    const res = await POST(postReq(fakeFile("rate.pdf", "application/pdf", 100), "ratecon"), { params: params() });
    expect(res.status).toBe(201);
    expect(updateMany).not.toHaveBeenCalled();
    expect(lastCreateInput?.needsReview).toBe(false);
  });

  it("an AI-only RATECON verification flips both Document and Load to needs-review", async () => {
    verifySnapshot = {
      grossConfirmed: null,
      vinConfirmed: null,
      method: "image-ocr",
      reviewRequired: true,
      reviewReason: "AI_SELF_CORROBORATION",
      checkedAt: "x",
    };
    const updateMany = vi.fn(async () => ({ count: 1 }));
    currentTx = { load: { findFirst: vi.fn(async () => ({ id: "load1" })), updateMany } };
    const res = await POST(postReq(fakeFile("rate.jpg", "image/jpeg", 100), "ratecon"), { params: params() });

    expect(res.status).toBe(201);
    expect(lastCreateInput?.needsReview).toBe(true);
    expect(updateMany).toHaveBeenCalledTimes(1);
  });
});
