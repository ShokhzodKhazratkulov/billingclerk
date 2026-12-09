import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  session,
  requireRole,
  withOrg,
  logAction,
  archiveSlot,
  restoreSlot,
  currentVersionFor,
  complianceDocFindFirst,
} = vi.hoisted(() => {
  const session = {
    orgId: "org_1",
    role: "admin",
    email: "admin@example.com",
    userId: "user_1",
  };
  const complianceDocFindFirst = vi.fn();
  const withOrg = vi.fn(async (_orgId: string, fn: (tx: unknown) => Promise<unknown>) =>
    fn({ complianceDoc: { findFirst: complianceDocFindFirst } })
  );
  return {
    session,
    requireRole: vi.fn(async () => session),
    withOrg,
    logAction: vi.fn(async () => undefined),
    archiveSlot: vi.fn(),
    restoreSlot: vi.fn(),
    currentVersionFor: vi.fn(),
    complianceDocFindFirst,
  };
});

vi.mock("@/lib/require-role", () => ({ requireRole }));
vi.mock("@/lib/with-org", () => ({ withOrg }));
vi.mock("@/lib/audit", () => ({ logAction }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));
vi.mock("@/lib/compliance/write", () => ({ archiveSlot, restoreSlot }));
vi.mock("@/lib/compliance/doc-current", () => ({ currentVersionFor }));

import { NextRequest, NextResponse } from "next/server";
import { GET, PATCH } from "./route";

function ctx(id: string) {
  return { params: Promise.resolve({ id }) };
}

function patchRequest(body: unknown = { archived: true }) {
  return new NextRequest("http://local/api/compliance/documents/doc_1", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  requireRole.mockResolvedValue(session);
  withOrg.mockImplementation(async (_orgId: string, fn: (tx: unknown) => Promise<unknown>) =>
    fn({ complianceDoc: { findFirst: complianceDocFindFirst } })
  );
});

describe("GET /api/compliance/documents/[id]", () => {
  it("returns the slot with its current version", async () => {
    complianceDocFindFirst.mockResolvedValue({ id: "doc_1", category: "CDL" });
    currentVersionFor.mockResolvedValue({ id: "v_1", expiresOn: "2027-01-01" });
    const res = await GET(new NextRequest("http://local/x"), ctx("doc_1"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.currentVersion).toEqual({ id: "v_1", expiresOn: "2027-01-01" });
    // R1-F2/R2-2: pin the exact role list — "driver" must never appear.
    expect(requireRole).toHaveBeenCalledWith(["admin", "dispatcher", "accountant", "readonly"]);
  });

  it("404s a cross-org id (findFirst returns null)", async () => {
    complianceDocFindFirst.mockResolvedValue(null);
    const res = await GET(new NextRequest("http://local/x"), ctx("doc_other_org"));
    expect(res.status).toBe(404);
    expect(currentVersionFor).not.toHaveBeenCalled();
  });

  it("404s an internal AccidentReport id before resolving its current version", async () => {
    complianceDocFindFirst.mockResolvedValue({
      id: "doc_internal",
      subjectType: "Org",
      category: "AccidentReport",
    });
    const res = await GET(new NextRequest("http://local/x"), ctx("doc_internal"));
    expect(res.status).toBe(404);
    expect(currentVersionFor).not.toHaveBeenCalled();
  });

  it("a driver-role session is refused 403 and never reaches the resolver (C2/L2-F2)", async () => {
    requireRole.mockResolvedValue(NextResponse.json({ error: "Forbidden" }, { status: 403 }) as never);
    const res = await GET(new NextRequest("http://local/x"), ctx("doc_1"));
    expect(res.status).toBe(403);
    expect(complianceDocFindFirst).not.toHaveBeenCalled();
  });
});

describe("PATCH /api/compliance/documents/[id] (archive/restore)", () => {
  it("a dispatcher (non-admin) role is refused server-side and no archive runs", async () => {
    requireRole.mockResolvedValue(
      NextResponse.json({ error: "Forbidden" }, { status: 403 }) as never
    );
    const res = await PATCH(patchRequest(), ctx("doc_1"));
    expect(res.status).toBe(403);
    expect(archiveSlot).not.toHaveBeenCalled();
  });

  it("archived:true calls archiveSlot once and logs the action", async () => {
    archiveSlot.mockResolvedValue({ ok: true });
    const res = await PATCH(patchRequest({ archived: true }), ctx("doc_1"));
    expect(res.status).toBe(200);
    expect(archiveSlot).toHaveBeenCalledTimes(1);
    expect(archiveSlot).toHaveBeenCalledWith(expect.anything(), "org_1", "doc_1");
    expect(restoreSlot).not.toHaveBeenCalled();
    expect(logAction).toHaveBeenCalledTimes(1);
    expect(logAction).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: "complianceDoc.archive" }),
      expect.anything()
    );
  });

  it("archived:false calls restoreSlot once and logs the restore (L5-F1/G1)", async () => {
    restoreSlot.mockResolvedValue({ ok: true });
    const res = await PATCH(patchRequest({ archived: false }), ctx("doc_1"));
    expect(res.status).toBe(200);
    expect(restoreSlot).toHaveBeenCalledTimes(1);
    expect(restoreSlot).toHaveBeenCalledWith(expect.anything(), "org_1", "doc_1");
    expect(archiveSlot).not.toHaveBeenCalled();
    expect(logAction).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: "complianceDoc.restore" }),
      expect.anything()
    );
  });

  it("404s when archiveSlot reports not-found (cross-org id or already archived) and does not log", async () => {
    archiveSlot.mockResolvedValue({ ok: false, refusal: { code: "not-found", status: 404 } });
    const res = await PATCH(patchRequest({ archived: true }), ctx("doc_other_org"));
    expect(res.status).toBe(404);
    expect(logAction).not.toHaveBeenCalled();
  });

  it("409s when restoreSlot reports the category was re-created while archived (G1)", async () => {
    restoreSlot.mockResolvedValue({ ok: false, refusal: { code: "category-active", status: 409 } });
    const res = await PATCH(patchRequest({ archived: false }), ctx("doc_1"));
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toBe("category-active");
    expect(logAction).not.toHaveBeenCalled();
  });

  it("422s archive and restore attempts for an internal AccidentReport slot", async () => {
    for (const [archived, action] of [
      [true, archiveSlot],
      [false, restoreSlot],
    ] as const) {
      action.mockResolvedValueOnce({
        ok: false,
        refusal: {
          code: "category-internal",
          status: 422,
          detail: { route: "/api/safety/accidents/[id]/police-report" },
        },
      });
      const res = await PATCH(patchRequest({ archived }), ctx("doc_internal"));
      expect(res.status).toBe(422);
      expect(await res.json()).toEqual({
        error: "category-internal",
        route: "/api/safety/accidents/[id]/police-report",
      });
    }
    expect(logAction).not.toHaveBeenCalled();
  });

  it("400s a missing `archived` field before calling either action", async () => {
    const res = await PATCH(patchRequest({}), ctx("doc_1"));
    expect(res.status).toBe(400);
    expect(archiveSlot).not.toHaveBeenCalled();
    expect(restoreSlot).not.toHaveBeenCalled();
  });

  it("400s an unexpected body field before calling either action", async () => {
    const res = await PATCH(patchRequest({ archived: true, unexpected: true }), ctx("doc_1"));
    expect(res.status).toBe(400);
    expect(archiveSlot).not.toHaveBeenCalled();
    expect(restoreSlot).not.toHaveBeenCalled();
  });
});
