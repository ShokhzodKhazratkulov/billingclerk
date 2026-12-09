import { beforeEach, describe, expect, it, vi } from "vitest";

const { session, requireRole, isStorageConfigured, createDocumentKey, putDocument, deleteDocument, getDocumentUrl, createStorageWriteIntent, createStorageCleanupIntentInTx, resolveStorageWriteIntentInTx, withOrg, logAction, captureError, setReportFile, readInspectionFile, calls } = vi.hoisted(() => {
  const session = { orgId: "org_1", role: "admin", email: "admin@example.com", userId: "user_1" };
  const calls: string[] = [];
  return {
    session,
    calls,
    requireRole: vi.fn(async () => session),
    isStorageConfigured: vi.fn(() => true),
    createDocumentKey: vi.fn(() => "documents/roadside-reports/org_1/2026/08/new-report.pdf"),
    putDocument: vi.fn(async () => { calls.push("putDocument"); return "documents/roadside-reports/org_1/2026/08/new-report.pdf"; }),
    deleteDocument: vi.fn(async (key: string) => { calls.push(`deleteDocument:${key}`); }),
    getDocumentUrl: vi.fn(async () => "https://r2.example/signed"),
    createStorageWriteIntent: vi.fn(async () => { calls.push("createStorageWriteIntent"); }),
    createStorageCleanupIntentInTx: vi.fn(async (_tx: unknown, input: { key: string }) => { calls.push(`createStorageCleanupIntent:${input.key}`); }),
    resolveStorageWriteIntentInTx: vi.fn(async (_tx: unknown, _orgId: string, key: string) => { calls.push(`resolveStorageWriteIntent:${key}`); }),
    withOrg: vi.fn(async (_orgId: string, fn: (tx: unknown) => Promise<unknown>) => { calls.push("withOrg"); return fn({}); }),
    logAction: vi.fn(async () => undefined),
    captureError: vi.fn(),
    setReportFile: vi.fn(),
    readInspectionFile: vi.fn(),
  };
});
vi.mock("@/lib/require-role", () => ({ requireRole }));
// isOrgNamespacedKey stays REAL (pure) so the C-6 pointer-scope check below
// is genuinely exercised through report-file.ts; only the four I/O functions
// are mocked (the compliance upload test's validateComplianceShape posture).
vi.mock("@/lib/storage", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/storage")>();
  return { ...actual, isStorageConfigured, createDocumentKey, putDocument, deleteDocument, getDocumentUrl };
});
vi.mock("@/lib/storage-write-intent", () => ({ createStorageWriteIntent, createStorageCleanupIntentInTx, resolveStorageWriteIntentInTx }));
vi.mock("@/lib/with-org", () => ({ withOrg }));
vi.mock("@/lib/audit", () => ({ logAction }));
vi.mock("@/lib/observe", () => ({ captureError }));
vi.mock("@/lib/roadside/write", () => ({ setReportFile }));
vi.mock("@/lib/roadside/read", () => ({ readInspectionFile }));

import { NextRequest, NextResponse } from "next/server";
import { GET, POST } from "./route";

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
function uploadRequest(file: File | null = new File(["pdf-bytes"], "report.pdf", { type: "application/pdf" })) {
  const form = new FormData();
  if (file) form.set("file", file);
  return new NextRequest("http://local/api/safety/roadside/insp_1/report", { method: "POST", body: form });
}
const NEW_KEY = "documents/roadside-reports/org_1/2026/08/new-report.pdf";
const OLD_KEY = "documents/roadside-reports/org_1/2026/07/old-report.pdf";

beforeEach(() => {
  vi.clearAllMocks();
  calls.length = 0;
  requireRole.mockResolvedValue(session);
  isStorageConfigured.mockReturnValue(true);
  createDocumentKey.mockReturnValue(NEW_KEY);
  putDocument.mockImplementation(async () => { calls.push("putDocument"); return NEW_KEY; });
  deleteDocument.mockImplementation(async (key: string) => { calls.push(`deleteDocument:${key}`); });
  createStorageWriteIntent.mockImplementation(async () => { calls.push("createStorageWriteIntent"); });
  createStorageCleanupIntentInTx.mockImplementation(async (_tx: unknown, input: { key: string }) => { calls.push(`createStorageCleanupIntent:${input.key}`); });
  resolveStorageWriteIntentInTx.mockImplementation(async (_tx: unknown, _orgId: string, key: string) => { calls.push(`resolveStorageWriteIntent:${key}`); });
  withOrg.mockImplementation(async (_orgId: string, fn: (tx: unknown) => Promise<unknown>) => { calls.push("withOrg"); return fn({}); });
});

describe("POST /api/safety/roadside/[id]/report", () => {
  it("503s when storage is off — no PUT, no write", async () => {
    isStorageConfigured.mockReturnValue(false);
    expect((await POST(uploadRequest(), ctx("insp_1"))).status).toBe(503);
    expect(putDocument).not.toHaveBeenCalled();
    expect(setReportFile).not.toHaveBeenCalled();
  });

  it("pins requireRole(['admin','dispatcher']); a readonly session is refused before the PUT", async () => {
    requireRole.mockResolvedValue(NextResponse.json({ error: "Forbidden" }, { status: 403 }) as never);
    expect((await POST(uploadRequest(), ctx("insp_1"))).status).toBe(403);
    expect(putDocument).not.toHaveBeenCalled();
    expect(requireRole).toHaveBeenCalledWith(["admin", "dispatcher"]);
  });

  it("400s no file / a disallowed MIME type / a >10MB file before the PUT", async () => {
    expect((await POST(uploadRequest(null), ctx("insp_1"))).status).toBe(400);
    expect((await POST(uploadRequest(new File(["x"], "m.exe", { type: "application/x-msdownload" })), ctx("insp_1"))).status).toBe(400);
    expect((await POST(uploadRequest(new File([new Uint8Array(10 * 1024 * 1024 + 1)], "big.pdf", { type: "application/pdf" })), ctx("insp_1"))).status).toBe(400);
    expect(putDocument).not.toHaveBeenCalled();
  });

  it("happy path: PUT intent precedes storage, while replacement cleanup commits with the pointer for the receipt-aware sweep", async () => {
    setReportFile.mockResolvedValue({ ok: true, inspection: { id: "insp_1", reportFilename: "report.pdf" }, previousFileKey: OLD_KEY, previousFilename: "old-report.pdf" });
    const res = await POST(uploadRequest(), ctx("insp_1"));
    expect(res.status).toBe(200);
    expect(createStorageWriteIntent).toHaveBeenCalledWith({
      orgId: "org_1",
      key: NEW_KEY,
      sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
      surface: "roadside-report",
    });
    expect(putDocument).toHaveBeenCalledWith(expect.any(Buffer), expect.objectContaining({ datePrefix: expect.stringMatching(/^roadside-reports\/org_1\/\d{4}\/\d{2}$/), contentType: "application/pdf", key: NEW_KEY }));
    expect(setReportFile).toHaveBeenCalledWith(expect.anything(), "org_1", "insp_1", { fileKey: NEW_KEY, filename: "report.pdf" });
    expect(resolveStorageWriteIntentInTx).toHaveBeenCalledWith(
      expect.anything(),
      "org_1",
      NEW_KEY,
      "roadside-report"
    );
    expect(createStorageCleanupIntentInTx).toHaveBeenCalledWith(
      expect.anything(),
      { orgId: "org_1", key: OLD_KEY, surface: "roadside-report" }
    );
    expect(deleteDocument).not.toHaveBeenCalled();
    expect(resolveStorageWriteIntentInTx).not.toHaveBeenCalledWith(
      expect.anything(),
      "org_1",
      OLD_KEY,
      "roadside-report"
    );
    expect(calls).toEqual([
      "createStorageWriteIntent",
      "putDocument",
      "withOrg",
      `createStorageCleanupIntent:${OLD_KEY}`,
      `resolveStorageWriteIntent:${NEW_KEY}`,
    ]);
    expect(logAction).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: "roadside.report.upload" }), expect.anything());
  });

  it("retains an exact durable key across an ambiguous PUT failure and attempts immediate compensation", async () => {
    putDocument.mockImplementationOnce(async () => {
      calls.push("putDocument");
      throw new Error("R2 acknowledgement timed out");
    });

    expect((await POST(uploadRequest(), ctx("insp_1"))).status).toBe(500);
    expect(createStorageWriteIntent).toHaveBeenCalledWith(expect.objectContaining({ orgId: "org_1", key: NEW_KEY }));
    expect(deleteDocument).toHaveBeenCalledWith(NEW_KEY);
    expect(resolveStorageWriteIntentInTx).not.toHaveBeenCalled();
    expect(calls).toEqual(["createStorageWriteIntent", "putDocument", `deleteDocument:${NEW_KEY}`]);
  });

  it("does not dispatch or compensate when the durable intent cannot be persisted", async () => {
    createStorageWriteIntent.mockRejectedValueOnce(new Error("intent database unavailable"));

    expect((await POST(uploadRequest(), ctx("insp_1"))).status).toBe(500);
    expect(putDocument).not.toHaveBeenCalled();
    expect(deleteDocument).not.toHaveBeenCalled();
    expect(resolveStorageWriteIntentInTx).not.toHaveBeenCalled();
  });

  it("a 301-char filename is a typed 400 filename-too-long BEFORE the PUT (panel L1-F3 — never the misleading 409 stamp-invariant after a 23514)", async () => {
    const res = await POST(uploadRequest(new File(["x"], `${"a".repeat(301)}.pdf`, { type: "application/pdf" })), ctx("insp_1"));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "filename-too-long", max: 300 });
    expect(putDocument).not.toHaveBeenCalled();
    expect(setReportFile).not.toHaveBeenCalled();
    // Exactly 300 is allowed through to the PUT.
    setReportFile.mockResolvedValue({ ok: true, inspection: { id: "insp_1" }, previousFileKey: null, previousFilename: null });
    expect((await POST(uploadRequest(new File(["x"], "a".repeat(296) + ".pdf", { type: "application/pdf" })), ctx("insp_1"))).status).toBe(200);
    expect(putDocument).toHaveBeenCalledTimes(1);
  });

  it("header-frozen (a certified/closed report, panel L1-F1) → 409, the NEW object is compensated and NO previous object is deleted", async () => {
    setReportFile.mockResolvedValue({ ok: false, refusal: { code: "header-frozen", status: 409, detail: { status: "CorrectionCertified" } } });
    const res = await POST(uploadRequest(), ctx("insp_1"));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "header-frozen", status: "CorrectionCertified" });
    expect(deleteDocument).toHaveBeenCalledTimes(1);
    expect(deleteDocument).toHaveBeenCalledWith(NEW_KEY);
    expect(logAction).not.toHaveBeenCalled();
  });

  it("the audit row records the previous filename and replacement fact without exposing its storage key", async () => {
    setReportFile.mockResolvedValue({ ok: true, inspection: { id: "insp_1" }, previousFileKey: OLD_KEY, previousFilename: "old-report.pdf" });
    expect((await POST(uploadRequest(), ctx("insp_1"))).status).toBe(200);
    expect(logAction).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: "roadside.report.upload",
        changes: expect.objectContaining({ previous: { reportFilename: "old-report.pdf" }, replaced: true }),
      }),
      expect.anything()
    );
    expect(JSON.stringify(logAction.mock.calls)).not.toContain(OLD_KEY);
  });

  it("never deletes an out-of-namespace PREVIOUS key on replace and raises an integrity alarm (C-6)", async () => {
    const foreignKey = "documents/roadside-reports/org_2/2026/07/private.pdf";
    setReportFile.mockResolvedValue({
      ok: true,
      inspection: { id: "insp_1" },
      previousFileKey: foreignKey,
      previousFilename: "private.pdf",
    });

    expect((await POST(uploadRequest(), ctx("insp_1"))).status).toBe(200);
    expect(deleteDocument).not.toHaveBeenCalled();
    expect(createStorageCleanupIntentInTx).not.toHaveBeenCalled();
    expect(captureError).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({
        scope: "api.safety.roadside.report.replace.namespace",
        extra: { orgId: "org_1", inspectionId: "insp_1" },
      })
    );
  });

  it("never deletes a replaced key in the request path because another same-org inspection may still receipt it", async () => {
    setReportFile.mockResolvedValue({
      ok: true,
      inspection: { id: "insp_1", reportFileKey: NEW_KEY, reportFilename: "report.pdf" },
      previousFileKey: OLD_KEY,
      previousFilename: "old-report.pdf",
    });
    const response = await POST(uploadRequest(), ctx("insp_1"));

    expect(response.status).toBe(200);
    expect(createStorageCleanupIntentInTx).toHaveBeenCalledWith(
      expect.anything(),
      { orgId: "org_1", key: OLD_KEY, surface: "roadside-report" }
    );
    expect(resolveStorageWriteIntentInTx).not.toHaveBeenCalledWith(
      expect.anything(),
      "org_1",
      OLD_KEY,
      "roadside-report"
    );
    expect(deleteDocument).not.toHaveBeenCalled();
    expect(captureError).not.toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({ scope: "api.safety.roadside.report.replace" })
    );
  });

  it("a writer refusal compensates by deleting the NEW object and maps the refusal (archived → 409, not-found → 404)", async () => {
    setReportFile.mockResolvedValue({ ok: false, refusal: { code: "archived", status: 409 } });
    expect((await POST(uploadRequest(), ctx("insp_1"))).status).toBe(409);
    expect(deleteDocument).toHaveBeenCalledWith(NEW_KEY);
    setReportFile.mockResolvedValue({ ok: false, refusal: { code: "not-found", status: 404 } });
    expect((await POST(uploadRequest(), ctx("insp_x"))).status).toBe(404);
    expect(logAction).not.toHaveBeenCalled();
  });

  it("an error thrown after the receipt transaction is dispatched defers cleanup to the durable reconciler (40P01 → 503)", async () => {
    setReportFile.mockRejectedValue(Object.assign(new Error("deadlock detected"), { code: "40P01" }));
    expect((await POST(uploadRequest(), ctx("insp_1"))).status).toBe(503);
    expect(deleteDocument).not.toHaveBeenCalled();
  });

  it("never deletes a live object when COMMIT succeeds but its acknowledgement is lost", async () => {
    setReportFile.mockResolvedValue({
      ok: true,
      inspection: { id: "insp_1", reportFileKey: NEW_KEY },
      previousFileKey: OLD_KEY,
      previousFilename: "old-report.pdf",
    });
    withOrg.mockImplementationOnce(async (_orgId: string, fn: (tx: unknown) => Promise<unknown>) => {
      await fn({});
      // Models the only observable fact at the route boundary: the receipt
      // callback and intent delete ran, but the database response was lost.
      throw new Error("database COMMIT acknowledgement lost");
    });

    expect((await POST(uploadRequest(), ctx("insp_1"))).status).toBe(500);
    expect(setReportFile).toHaveBeenCalled();
    expect(createStorageCleanupIntentInTx).toHaveBeenCalledWith(
      expect.anything(),
      { orgId: "org_1", key: OLD_KEY, surface: "roadside-report" }
    );
    expect(resolveStorageWriteIntentInTx).toHaveBeenCalled();
    expect(deleteDocument).not.toHaveBeenCalled();
  });
});

describe("GET /api/safety/roadside/[id]/report", () => {
  it("pins the four read roles and 302s to the presigned URL for an in-namespace key", async () => {
    readInspectionFile.mockResolvedValue({ reportFileKey: OLD_KEY, reportFilename: "old-report.pdf" });
    const res = await GET(new NextRequest("http://local/x"), ctx("insp_1"));
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("https://r2.example/signed");
    expect(requireRole).toHaveBeenCalledWith(["admin", "dispatcher", "accountant", "readonly"]);
    expect(getDocumentUrl).toHaveBeenCalledWith(OLD_KEY);
  });

  it("404s a missing row and a row with no file — never a broken redirect", async () => {
    readInspectionFile.mockResolvedValue(null);
    expect((await GET(new NextRequest("http://local/x"), ctx("insp_x"))).status).toBe(404);
    readInspectionFile.mockResolvedValue({ reportFileKey: null, reportFilename: null });
    expect((await GET(new NextRequest("http://local/x"), ctx("insp_1"))).status).toBe(404);
    expect(getDocumentUrl).not.toHaveBeenCalled();
  });

  it("a stored pointer OUTSIDE this org's roadside-reports namespace is a 404 + captureError, never served (C-6, row-scope ≠ pointer-scope)", async () => {
    readInspectionFile.mockResolvedValue({ reportFileKey: "documents/roadside-reports/org_2/2026/08/private.pdf", reportFilename: "p.pdf" });
    expect((await GET(new NextRequest("http://local/x"), ctx("insp_1"))).status).toBe(404);
    readInspectionFile.mockResolvedValue({ reportFileKey: "documents/compliance-docs/org_1/x.pdf", reportFilename: "x.pdf" });
    expect((await GET(new NextRequest("http://local/x"), ctx("insp_1"))).status).toBe(404);
    readInspectionFile.mockResolvedValue({
      reportFileKey: "documents/roadside-reports/org_1/%2e%2e/org_2/private.pdf",
      reportFilename: "encoded.pdf",
    });
    expect((await GET(new NextRequest("http://local/x"), ctx("insp_1"))).status).toBe(404);
    expect(captureError).toHaveBeenCalledTimes(3);
    expect(captureError).toHaveBeenCalledWith(expect.any(Error), expect.objectContaining({ scope: "api.safety.roadside.report.namespace" }));
    expect(getDocumentUrl).not.toHaveBeenCalled();
  });
});
