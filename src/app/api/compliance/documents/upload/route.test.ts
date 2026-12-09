import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  session,
  requireRole,
  isStorageConfigured,
  putDocument,
  deleteDocument,
  withOrg,
  logAction,
  upsertSlotAndVersion,
} = vi.hoisted(() => {
  const session = {
    orgId: "org_1",
    role: "admin",
    email: "admin@example.com",
    userId: "user_1",
  };
  return {
    session,
    requireRole: vi.fn(async () => session),
    isStorageConfigured: vi.fn(() => true),
    putDocument: vi.fn(),
    deleteDocument: vi.fn(async () => undefined),
    withOrg: vi.fn(async (_orgId: string, fn: (tx: unknown) => Promise<unknown>) => fn({})),
    logAction: vi.fn(async () => undefined),
    upsertSlotAndVersion: vi.fn(),
  };
});

vi.mock("@/lib/require-role", () => ({ requireRole }));
vi.mock("@/lib/storage", () => ({ isStorageConfigured, putDocument, deleteDocument }));
vi.mock("@/lib/with-org", () => ({ withOrg }));
vi.mock("@/lib/audit", () => ({ logAction }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));
// validateComplianceShape stays REAL (pure — resolves via the actual catalog)
// so the C1 pre-PUT shape checks are genuinely exercised; only the tx-bound
// upsertSlotAndVersion is mocked.
vi.mock("@/lib/compliance/write", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/compliance/write")>();
  return { ...actual, upsertSlotAndVersion };
});

import { NextRequest, NextResponse } from "next/server";
import { POST } from "./route";

function uploadRequest(
  fields: Record<string, string> = { subjectType: "Driver", driverId: "drv_1", category: "CDL", expiresOn: "2027-01-01" },
  file: File = new File(["pdf-bytes"], "cdl.pdf", { type: "application/pdf" })
) {
  const form = new FormData();
  form.set("file", file);
  for (const [key, value] of Object.entries(fields)) form.set(key, value);
  return new NextRequest("http://local/api/compliance/documents/upload", {
    method: "POST",
    body: form,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  requireRole.mockResolvedValue(session);
  isStorageConfigured.mockReturnValue(true);
  putDocument.mockResolvedValue("documents/compliance-docs/org_1/2026/08/cdl.pdf");
  deleteDocument.mockResolvedValue(undefined);
  withOrg.mockImplementation(async (_orgId: string, fn: (tx: unknown) => Promise<unknown>) => fn({}));
});

describe("POST /api/compliance/documents/upload", () => {
  it("a viewer role is refused server-side and no write runs", async () => {
    requireRole.mockResolvedValue(
      NextResponse.json({ error: "Forbidden" }, { status: 403 }) as never
    );
    const res = await POST(uploadRequest());
    expect(res.status).toBe(403);
    expect(upsertSlotAndVersion).not.toHaveBeenCalled();
  });

  it("503s when storage is not configured — no metadata-only fallback save", async () => {
    isStorageConfigured.mockReturnValue(false);
    const res = await POST(uploadRequest());
    expect(res.status).toBe(503);
    expect(putDocument).not.toHaveBeenCalled();
    expect(upsertSlotAndVersion).not.toHaveBeenCalled();
  });

  it("400s a disallowed MIME type", async () => {
    const res = await POST(
      uploadRequest(undefined, new File(["x"], "malware.exe", { type: "application/x-msdownload" }))
    );
    expect(res.status).toBe(400);
    expect(putDocument).not.toHaveBeenCalled();
  });

  it("400s a file over 10MB", async () => {
    const bigBytes = new Uint8Array(10 * 1024 * 1024 + 1);
    const res = await POST(
      uploadRequest(undefined, new File([bigBytes], "big.pdf", { type: "application/pdf" }))
    );
    expect(res.status).toBe(400);
    expect(putDocument).not.toHaveBeenCalled();
  });

  it("400s a malformed body (missing category) before minting a key", async () => {
    const res = await POST(uploadRequest({ subjectType: "Driver", driverId: "drv_1" }));
    expect(res.status).toBe(400);
    expect(putDocument).not.toHaveBeenCalled();
    expect(upsertSlotAndVersion).not.toHaveBeenCalled();
  });

  it("400s an unknown category BEFORE minting a key — validateComplianceShape runs before the PUT (C1/L2-F1)", async () => {
    const res = await POST(uploadRequest({ subjectType: "Driver", driverId: "drv_1", category: "NotACategory" }));
    expect(res.status).toBe(400);
    expect(putDocument).not.toHaveBeenCalled();
    expect(deleteDocument).not.toHaveBeenCalled();
    expect(upsertSlotAndVersion).not.toHaveBeenCalled();
  });

  it("422s a Document with no expiresOn BEFORE minting a key (C1/L2-F1)", async () => {
    const res = await POST(uploadRequest({ subjectType: "Driver", driverId: "drv_1", category: "CDL" }));
    expect(res.status).toBe(422);
    expect(putDocument).not.toHaveBeenCalled();
    expect(upsertSlotAndVersion).not.toHaveBeenCalled();
  });

  it("404s a cross-org subject via the writer's subject-not-found refusal AND deletes the orphaned object (L2-F1)", async () => {
    upsertSlotAndVersion.mockResolvedValue({
      ok: false,
      refusal: { code: "subject-not-found", status: 404 },
    });
    const res = await POST(uploadRequest());
    expect(res.status).toBe(404);
    expect(putDocument).toHaveBeenCalledTimes(1);
    expect(deleteDocument).toHaveBeenCalledWith("documents/compliance-docs/org_1/2026/08/cdl.pdf");
  });

  it("422s a missing-consent refusal AND deletes the orphaned R2 object (the exact §12.3 case, L2-F1)", async () => {
    upsertSlotAndVersion.mockResolvedValue({
      ok: false,
      refusal: { code: "missing-consent", status: 422, detail: { requires: "MvrConsent" } },
    });
    const res = await POST(
      uploadRequest({ subjectType: "Driver", driverId: "drv_1", category: "MVR", expiresOn: "2027-01-01" })
    );
    expect(res.status).toBe(422);
    expect(deleteDocument).toHaveBeenCalledWith("documents/compliance-docs/org_1/2026/08/cdl.pdf");
  });

  it("422s the internal AccidentReport category before PUT or tenant work", async () => {
    const res = await POST(uploadRequest({ subjectType: "Org", category: "AccidentReport" }));
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({
      error: "category-internal",
      route: "/api/safety/accidents/[id]/police-report",
    });
    expect(putDocument).not.toHaveBeenCalled();
    expect(withOrg).not.toHaveBeenCalled();
    expect(upsertSlotAndVersion).not.toHaveBeenCalled();
    expect(deleteDocument).not.toHaveBeenCalled();
  });

  it("deletes the orphaned object when the DB write throws (L2-F1)", async () => {
    upsertSlotAndVersion.mockRejectedValue(new Error("boom"));
    const res = await POST(uploadRequest());
    expect(res.status).toBe(500);
    expect(deleteDocument).toHaveBeenCalledWith("documents/compliance-docs/org_1/2026/08/cdl.pdf");
  });

  it("a driver/unit FK violation on the write maps to 409 and still compensates (G3/L5-F4)", async () => {
    upsertSlotAndVersion.mockRejectedValue(
      Object.assign(new Error("violates RESTRICT setting of foreign key constraint"), { code: "23503" })
    );
    const res = await POST(uploadRequest());
    expect(res.status).toBe(409);
    expect(deleteDocument).toHaveBeenCalledWith("documents/compliance-docs/org_1/2026/08/cdl.pdf");
  });

  it("a catalog CHECK violation on the write maps to 422 catalog-changed and still compensates the R2 object (H2/L5-F1)", async () => {
    upsertSlotAndVersion.mockRejectedValue(
      Object.assign(new Error('new row for relation "ComplianceDoc" violates check constraint "ComplianceDoc_catalog_check"'), {
        code: "23514",
      })
    );
    const res = await POST(uploadRequest());
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual(expect.objectContaining({ error: "catalog-changed" }));
    expect(deleteDocument).toHaveBeenCalledWith("documents/compliance-docs/org_1/2026/08/cdl.pdf");
  });

  it("the happy path mints the key, calls upsertSlotAndVersion once with it, snapshots the caller's email, and logs — never deletes", async () => {
    upsertSlotAndVersion.mockResolvedValue({
      ok: true,
      doc: { id: "doc_1", category: "CDL", docClass: "Document" },
      version: { id: "v_1", expiresOn: "2027-01-01" },
      supersededVersionId: null,
    });
    const res = await POST(uploadRequest());
    expect(res.status).toBe(200);
    expect(putDocument).toHaveBeenCalledTimes(1);
    expect(upsertSlotAndVersion).toHaveBeenCalledTimes(1);
    expect(upsertSlotAndVersion).toHaveBeenCalledWith(
      expect.anything(),
      "org_1",
      expect.objectContaining({
        subject: { type: "Driver", id: "drv_1" },
        category: "CDL",
        fileKey: "documents/compliance-docs/org_1/2026/08/cdl.pdf",
        recordedByEmail: "admin@example.com",
      })
    );
    expect(logAction).toHaveBeenCalledTimes(1);
    expect(deleteDocument).not.toHaveBeenCalled();
  });
});
