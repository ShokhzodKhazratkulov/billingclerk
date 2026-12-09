import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  session,
  requireRole,
  withOrg,
  logAction,
  upsertSlotAndVersion,
  listSlotsWithCurrentVersion,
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
    withOrg: vi.fn(async (_orgId: string, fn: (tx: unknown) => Promise<unknown>) => fn({})),
    logAction: vi.fn(async () => undefined),
    upsertSlotAndVersion: vi.fn(),
    listSlotsWithCurrentVersion: vi.fn(),
  };
});

vi.mock("@/lib/require-role", () => ({ requireRole }));
vi.mock("@/lib/with-org", () => ({ withOrg }));
vi.mock("@/lib/audit", () => ({ logAction }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));
vi.mock("@/lib/compliance/write", () => ({ upsertSlotAndVersion }));
vi.mock("@/lib/compliance/doc-current", () => ({ listSlotsWithCurrentVersion }));

import { NextRequest, NextResponse } from "next/server";
import { GET, POST } from "./route";

function getRequest(query: string) {
  return new NextRequest(`http://local/api/compliance/documents${query}`);
}

function postRequest(body: unknown) {
  return new NextRequest("http://local/api/compliance/documents", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  requireRole.mockResolvedValue(session);
  withOrg.mockImplementation(async (_orgId: string, fn: (tx: unknown) => Promise<unknown>) => fn({}));
});

describe("GET /api/compliance/documents", () => {
  it("returns the subject's slots (active only by default)", async () => {
    listSlotsWithCurrentVersion.mockResolvedValue([{ id: "doc_1", category: "CDL" }]);
    const res = await GET(getRequest("?subjectType=Driver&driverId=drv_1"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([{ id: "doc_1", category: "CDL" }]);
    // R1-F2/R2-2: pin the exact role list — "driver" must never appear.
    expect(requireRole).toHaveBeenCalledWith(["admin", "dispatcher", "accountant", "readonly"]);
    expect(listSlotsWithCurrentVersion).toHaveBeenCalledWith(
      expect.anything(),
      "org_1",
      { type: "Driver", id: "drv_1" },
      { includeArchived: false }
    );
  });

  it("400s a Driver query with no driverId, before touching tenant data", async () => {
    const res = await GET(getRequest("?subjectType=Driver"));
    expect(res.status).toBe(400);
    expect(listSlotsWithCurrentVersion).not.toHaveBeenCalled();
  });

  it("accepts an Org query with no id at all", async () => {
    listSlotsWithCurrentVersion.mockResolvedValue([]);
    const res = await GET(getRequest("?subjectType=Org"));
    expect(res.status).toBe(200);
    expect(listSlotsWithCurrentVersion).toHaveBeenCalledWith(
      expect.anything(),
      "org_1",
      { type: "Org" },
      { includeArchived: false }
    );
  });

  it("threads ?includeArchived=1 through to the resolver (L4-F4/G1)", async () => {
    listSlotsWithCurrentVersion.mockResolvedValue([]);
    const res = await GET(getRequest("?subjectType=Driver&driverId=drv_1&includeArchived=1"));
    expect(res.status).toBe(200);
    expect(listSlotsWithCurrentVersion).toHaveBeenCalledWith(
      expect.anything(),
      "org_1",
      { type: "Driver", id: "drv_1" },
      { includeArchived: true }
    );
  });

  it("hides internal AccidentReport slots from active and archived generic reads", async () => {
    listSlotsWithCurrentVersion.mockResolvedValue([
      { id: "doc_internal_active", subjectType: "Org", category: "AccidentReport", archivedAt: null },
      { id: "doc_internal_archived", subjectType: "Org", category: "AccidentReport", archivedAt: "2026-08-30" },
      { id: "doc_public", subjectType: "Org", category: "BOC3", archivedAt: null },
    ]);
    const res = await GET(getRequest("?subjectType=Org&includeArchived=1"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([
      { id: "doc_public", subjectType: "Org", category: "BOC3", archivedAt: null },
    ]);
  });

  it("a driver-role session is refused 403 and never reaches the resolver (C2/L2-F2)", async () => {
    requireRole.mockResolvedValue(NextResponse.json({ error: "Forbidden" }, { status: 403 }) as never);
    const res = await GET(getRequest("?subjectType=Driver&driverId=drv_1"));
    expect(res.status).toBe(403);
    expect(listSlotsWithCurrentVersion).not.toHaveBeenCalled();
  });
});

describe("POST /api/compliance/documents", () => {
  it("a Truck subject POST obeys the SAME requireRole(['admin','dispatcher']) gate as a Driver (§8.15/D-8 — no per-subject role branch)", async () => {
    upsertSlotAndVersion.mockResolvedValue({
      ok: true,
      doc: { id: "doc_truck_1", category: "Registration", docClass: "Document" },
      version: { id: "v_truck_1", expiresOn: "2027-01-01" },
      supersededVersionId: null,
    });
    const res = await POST(
      postRequest({ subjectType: "Truck", truckId: "trk_1", category: "Registration", expiresOn: "2027-01-01" })
    );
    expect(res.status).toBe(200);
    expect(requireRole).toHaveBeenCalledWith(["admin", "dispatcher"]);
    expect(upsertSlotAndVersion).toHaveBeenCalledWith(
      expect.anything(),
      "org_1",
      expect.objectContaining({ subject: { type: "Truck", id: "trk_1" } })
    );
  });

  it("a dispatcher role POSTing an Org registration is allowed — SAF-3's admin-only ask is NOT special-cased per subject (§13 D-8)", async () => {
    requireRole.mockResolvedValue({ ...session, role: "dispatcher" });
    upsertSlotAndVersion.mockResolvedValue({
      ok: true,
      doc: { id: "doc_org_1", category: "UCR", docClass: "Document" },
      version: { id: "v_org_1", expiresOn: "2027-01-01" },
      supersededVersionId: null,
    });
    const res = await POST(postRequest({ subjectType: "Org", category: "UCR", expiresOn: "2027-01-01" }));
    expect(res.status).toBe(200);
    expect(requireRole).toHaveBeenCalledWith(["admin", "dispatcher"]);
  });

  it("a viewer role is refused server-side and no write runs", async () => {
    requireRole.mockResolvedValue(
      NextResponse.json({ error: "Forbidden" }, { status: 403 }) as never
    );
    const res = await POST(postRequest({ subjectType: "Driver", driverId: "drv_1", category: "CDL" }));
    expect(res.status).toBe(403);
    expect(upsertSlotAndVersion).not.toHaveBeenCalled();
  });

  it("400s a malformed body before calling the writer", async () => {
    const res = await POST(postRequest({ subjectType: "Driver" })); // no driverId, no category
    expect(res.status).toBe(400);
    expect(upsertSlotAndVersion).not.toHaveBeenCalled();
  });

  it("the happy path calls upsertSlotAndVersion exactly once, logs the action, and snapshots the caller's email (D-9)", async () => {
    upsertSlotAndVersion.mockResolvedValue({
      ok: true,
      doc: { id: "doc_1", category: "CDL", docClass: "Document" },
      version: { id: "v_1", expiresOn: "2027-01-01" },
      supersededVersionId: null,
    });
    const res = await POST(
      postRequest({ subjectType: "Driver", driverId: "drv_1", category: "CDL", expiresOn: "2027-01-01" })
    );
    expect(res.status).toBe(200);
    expect(upsertSlotAndVersion).toHaveBeenCalledTimes(1);
    expect(upsertSlotAndVersion).toHaveBeenCalledWith(
      expect.anything(),
      "org_1",
      expect.objectContaining({
        subject: { type: "Driver", id: "drv_1" },
        category: "CDL",
        fileKey: null,
        recordedByEmail: "admin@example.com",
      })
    );
    expect(logAction).toHaveBeenCalledTimes(1);
  });

  it("logs the REAL supersededVersionId, never a null literal (L2-F3)", async () => {
    upsertSlotAndVersion.mockResolvedValue({
      ok: true,
      doc: { id: "doc_1", category: "CDL", docClass: "Document" },
      version: { id: "v_2", expiresOn: "2028-01-01" },
      supersededVersionId: "v_1",
    });
    await POST(postRequest({ subjectType: "Driver", driverId: "drv_1", category: "CDL", expiresOn: "2028-01-01" }));
    expect(logAction).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ changes: expect.objectContaining({ supersededVersionId: "v_1" }) }),
      expect.anything()
    );
  });

  it("a refusal from the writer maps to the refusal's status and does not log", async () => {
    upsertSlotAndVersion.mockResolvedValue({
      ok: false,
      refusal: { code: "missing-consent", status: 422, detail: { requires: "MvrConsent" } },
    });
    const res = await POST(
      postRequest({ subjectType: "Driver", driverId: "drv_1", category: "MVR", expiresOn: "2027-01-01" })
    );
    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.error).toBe("missing-consent");
    expect(logAction).not.toHaveBeenCalled();
  });

  it("refuses the internal AccidentReport category and preserves its owning route", async () => {
    upsertSlotAndVersion.mockResolvedValue({
      ok: false,
      refusal: {
        code: "category-internal",
        status: 422,
        detail: { route: "/api/safety/accidents/[id]/police-report" },
      },
    });
    const res = await POST(postRequest({ subjectType: "Org", category: "AccidentReport" }));
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({
      error: "category-internal",
      route: "/api/safety/accidents/[id]/police-report",
    });
    expect(logAction).not.toHaveBeenCalled();
  });

  it("400s an Agreement create with no signedOn before calling the writer (L4-F2/B5)", async () => {
    const res = await POST(
      postRequest({ subjectType: "Driver", driverId: "drv_1", category: "W9" })
    );
    expect(res.status).toBe(400);
    expect(upsertSlotAndVersion).not.toHaveBeenCalled();
  });

  it("a driver/unit FK violation on the write maps to 409, not 500 (G3/L5-F4)", async () => {
    upsertSlotAndVersion.mockRejectedValue(
      Object.assign(new Error("violates RESTRICT setting of foreign key constraint"), { code: "23503" })
    );
    const res = await POST(
      postRequest({ subjectType: "Driver", driverId: "drv_1", category: "CDL", expiresOn: "2027-01-01" })
    );
    expect(res.status).toBe(409);
  });

  it("a catalog CHECK violation on the write maps to 422 catalog-changed, not 500 (H2/L5-F1)", async () => {
    upsertSlotAndVersion.mockRejectedValue(
      Object.assign(new Error('new row for relation "ComplianceDoc" violates check constraint "ComplianceDoc_catalog_check"'), {
        code: "23514",
      })
    );
    const res = await POST(
      postRequest({ subjectType: "Org", category: "MCCertificate" })
    );
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual(
      expect.objectContaining({ error: "catalog-changed" })
    );
  });
});
