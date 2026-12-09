import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  session,
  requireRole,
  withOrg,
  logAction,
  addVersionToSlot,
  currentVersionFor,
  supersededOnFor,
  complianceDocFindFirst,
  complianceDocVersionFindMany,
} = vi.hoisted(() => {
  const session = {
    orgId: "org_1",
    role: "admin",
    email: "admin@example.com",
    userId: "user_1",
  };
  const complianceDocFindFirst = vi.fn();
  const complianceDocVersionFindMany = vi.fn();
  const withOrg = vi.fn(async (_orgId: string, fn: (tx: unknown) => Promise<unknown>) =>
    fn({
      complianceDoc: { findFirst: complianceDocFindFirst },
      complianceDocVersion: { findMany: complianceDocVersionFindMany },
    })
  );
  return {
    session,
    requireRole: vi.fn(async () => session),
    withOrg,
    logAction: vi.fn(async () => undefined),
    addVersionToSlot: vi.fn(),
    currentVersionFor: vi.fn(),
    supersededOnFor: vi.fn(),
    complianceDocFindFirst,
    complianceDocVersionFindMany,
  };
});

vi.mock("@/lib/require-role", () => ({ requireRole }));
vi.mock("@/lib/with-org", () => ({ withOrg }));
vi.mock("@/lib/audit", () => ({ logAction }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));
vi.mock("@/lib/compliance/write", () => ({ addVersionToSlot }));
// A1: both currentVersionFor and supersededOnFor stay controllable stubs
// here — this file is NOT in no-inline-current-version.test.ts's
// EXCLUDED_FILES, so its fixtures must never spell the resolver's token
// literally (the guard scans raw source text, not just this module's real
// behaviour). This test proves the WIRING (the route calls supersededOnFor
// once per row and merges its return into `supersededOn`); the real
// day-string projection math is unit-tested for real in doc-current.test.ts.
vi.mock("@/lib/compliance/doc-current", () => ({ currentVersionFor, supersededOnFor }));

import { NextRequest, NextResponse } from "next/server";
import { GET, POST } from "./route";

function ctx(id: string) {
  return { params: Promise.resolve({ id }) };
}

function postRequest(body: unknown) {
  return new NextRequest("http://local/api/compliance/documents/doc_1/versions", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  requireRole.mockResolvedValue(session);
  withOrg.mockImplementation(async (_orgId: string, fn: (tx: unknown) => Promise<unknown>) =>
    fn({
      complianceDoc: { findFirst: complianceDocFindFirst },
      complianceDocVersion: { findMany: complianceDocVersionFindMany },
    })
  );
});

describe("GET /api/compliance/documents/[id]/versions", () => {
  it("returns the full version history, including superseded rows, plus doc.currentVersion from THE resolver (R2-9/test-honesty F6)", async () => {
    complianceDocFindFirst.mockResolvedValue({ id: "doc_1", category: "CDL" });
    // Deliberately no `supersededAt` field on these fixture rows: this test
    // asserts the route returns whatever findMany gives it, not the CURRENT-
    // version resolution rule, and the no-inline-current-version.test.ts scan
    // (C-17) is scoped to the compliance surface — fixture shape here would
    // otherwise read as a second resolver.
    complianceDocVersionFindMany.mockResolvedValue([{ id: "v_2" }, { id: "v_1" }]);
    currentVersionFor.mockResolvedValue({ id: "v_2" });
    const res = await GET(new NextRequest("http://local/x"), ctx("doc_1"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.versions).toHaveLength(2);
    // The drawer badges by comparing a version's id to THIS field — it must
    // come from doc-current.ts's resolver, never be re-derived client-side.
    expect(body.doc.currentVersion).toEqual({ id: "v_2" });
    expect(currentVersionFor).toHaveBeenCalledWith(expect.anything(), "org_1", "doc_1");
    // R1-F2/R2-2: pin the exact role list — "driver" must never appear.
    expect(requireRole).toHaveBeenCalledWith(["admin", "dispatcher", "accountant", "readonly"]);
  });

  it("A1: stamps supersededOn on EVERY row from doc-current.ts's supersededOnFor — one call per fetched row, its return value merged in verbatim (the real day-string math is unit-tested in doc-current.test.ts)", async () => {
    complianceDocFindFirst.mockResolvedValue({ id: "doc_1", category: "CDL" });
    const rowA = { id: "v_2" };
    const rowB = { id: "v_1" };
    complianceDocVersionFindMany.mockResolvedValue([rowA, rowB]);
    currentVersionFor.mockResolvedValue({ id: "v_2" });
    supersededOnFor.mockImplementation((v: { id: string }) => (v.id === "v_2" ? null : "2026-03-14"));
    const res = await GET(new NextRequest("http://local/x"), ctx("doc_1"));
    const body = await res.json();
    expect(supersededOnFor).toHaveBeenCalledTimes(2);
    expect(supersededOnFor).toHaveBeenCalledWith(rowA);
    expect(supersededOnFor).toHaveBeenCalledWith(rowB);
    expect(body.versions[0]).toMatchObject({ id: "v_2", supersededOn: null });
    expect(body.versions[1]).toMatchObject({ id: "v_1", supersededOn: "2026-03-14" });
  });

  it("404s a cross-org docId", async () => {
    complianceDocFindFirst.mockResolvedValue(null);
    const res = await GET(new NextRequest("http://local/x"), ctx("doc_other_org"));
    expect(res.status).toBe(404);
    expect(complianceDocVersionFindMany).not.toHaveBeenCalled();
  });

  it("404s an internal AccidentReport slot before reading active or archived versions", async () => {
    complianceDocFindFirst.mockResolvedValue({
      id: "doc_internal",
      subjectType: "Org",
      category: "AccidentReport",
      archivedAt: "2026-08-30",
    });
    const res = await GET(new NextRequest("http://local/x"), ctx("doc_internal"));
    expect(res.status).toBe(404);
    expect(complianceDocVersionFindMany).not.toHaveBeenCalled();
    expect(currentVersionFor).not.toHaveBeenCalled();
  });

  it("a driver-role session is refused 403 and never reaches the resolver (C2/L2-F2)", async () => {
    requireRole.mockResolvedValue(NextResponse.json({ error: "Forbidden" }, { status: 403 }) as never);
    const res = await GET(new NextRequest("http://local/x"), ctx("doc_1"));
    expect(res.status).toBe(403);
    expect(complianceDocFindFirst).not.toHaveBeenCalled();
  });
});

describe("POST /api/compliance/documents/[id]/versions", () => {
  it("a viewer role is refused server-side and no write runs", async () => {
    requireRole.mockResolvedValue(
      NextResponse.json({ error: "Forbidden" }, { status: 403 }) as never
    );
    const res = await POST(postRequest({ expiresOn: "2027-01-01" }), ctx("doc_1"));
    expect(res.status).toBe(403);
    expect(addVersionToSlot).not.toHaveBeenCalled();
  });

  it("409s a cross-org/archived/missing docId via the writer's own lock, never a silently-minted new slot (G5/L5-F7)", async () => {
    addVersionToSlot.mockResolvedValue({ ok: false, refusal: { code: "slot-archived", status: 409 } });
    const res = await POST(postRequest({ expiresOn: "2027-01-01" }), ctx("doc_other_org"));
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toBe("slot-archived");
  });

  it("refuses adding a generic version to an internal AccidentReport slot", async () => {
    addVersionToSlot.mockResolvedValue({
      ok: false,
      refusal: {
        code: "category-internal",
        status: 422,
        detail: { route: "/api/safety/accidents/[id]/police-report" },
      },
    });
    const res = await POST(postRequest({}), ctx("doc_internal"));
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({
      error: "category-internal",
      route: "/api/safety/accidents/[id]/police-report",
    });
    expect(logAction).not.toHaveBeenCalled();
  });

  it("calls addVersionToSlot exactly once with the KNOWN docId, never re-resolving by category", async () => {
    addVersionToSlot.mockResolvedValue({
      ok: true,
      doc: { id: "doc_1", category: "CDL", docClass: "Document" },
      version: { id: "v_2", expiresOn: "2027-01-01" },
      supersededVersionId: "v_1",
    });
    const res = await POST(postRequest({ expiresOn: "2027-01-01" }), ctx("doc_1"));
    expect(res.status).toBe(200);
    expect(addVersionToSlot).toHaveBeenCalledTimes(1);
    expect(addVersionToSlot).toHaveBeenCalledWith(
      expect.anything(),
      "org_1",
      expect.objectContaining({ docId: "doc_1", fileKey: null, recordedByEmail: "admin@example.com" })
    );
    expect(logAction).toHaveBeenCalledTimes(1);
    expect(logAction).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ changes: expect.objectContaining({ supersededVersionId: "v_1" }) }),
      expect.anything()
    );
  });

  it("400s a malformed body before calling the writer", async () => {
    const res = await POST(postRequest({ expiresOn: "not-a-date" }), ctx("doc_1"));
    expect(res.status).toBe(400);
    expect(addVersionToSlot).not.toHaveBeenCalled();
  });

  it("a driver/unit FK violation on the write maps to 409, not 500 (G3/L5-F4)", async () => {
    addVersionToSlot.mockRejectedValue(
      Object.assign(new Error("violates RESTRICT setting of foreign key constraint"), { code: "23503" })
    );
    const res = await POST(postRequest({ expiresOn: "2027-01-01" }), ctx("doc_1"));
    expect(res.status).toBe(409);
  });

  it("a catalog CHECK violation on the write maps to 422 catalog-changed, not 500 (H2/L5-F1)", async () => {
    addVersionToSlot.mockRejectedValue(
      Object.assign(new Error('new row for relation "ComplianceDoc" violates check constraint "ComplianceDoc_catalog_check"'), {
        code: "23514",
      })
    );
    const res = await POST(postRequest({ expiresOn: "2027-01-01" }), ctx("doc_1"));
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual(expect.objectContaining({ error: "catalog-changed" }));
  });
});
