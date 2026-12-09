import { beforeEach, describe, expect, it, vi } from "vitest";

const { session, requireRole, withOrg, logAction, addViolation } = vi.hoisted(() => {
  const session = { orgId: "org_1", role: "dispatcher", email: "d@example.com", userId: "user_1" };
  return {
    session,
    requireRole: vi.fn(async () => session),
    withOrg: vi.fn(async (_orgId: string, fn: (tx: unknown) => Promise<unknown>) => fn({})),
    logAction: vi.fn(async () => undefined),
    addViolation: vi.fn(),
  };
});
vi.mock("@/lib/require-role", () => ({ requireRole }));
vi.mock("@/lib/with-org", () => ({ withOrg }));
vi.mock("@/lib/audit", () => ({ logAction }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));
vi.mock("@/lib/roadside/write", () => ({ addViolation }));

import { NextRequest, NextResponse } from "next/server";
import { POST } from "./route";

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const VALID = { section: "393.75(a)(1)", description: "Tire tread depth", outOfService: true, unitType: "Truck", fineCents: 50000 };
const postRequest = (body: unknown) =>
  new NextRequest("http://local/api/safety/roadside/insp_1/violations", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

beforeEach(() => {
  vi.clearAllMocks();
  requireRole.mockResolvedValue(session);
  withOrg.mockImplementation(async (_orgId: string, fn: (tx: unknown) => Promise<unknown>) => fn({}));
});

describe("POST /api/safety/roadside/[id]/violations", () => {
  it("pins requireRole(['admin','dispatcher']), delegates, logs against the INSPECTION with the violation id, returns 201 { violation, inspection }", async () => {
    addViolation.mockResolvedValue({
      ok: true,
      violation: { id: "v_1", ...VALID },
      before: null,
      inspection: { id: "insp_1", outOfService: true, totalFineCents: 50000 },
    });
    const res = await POST(postRequest(VALID), ctx("insp_1"));
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.inspection).toEqual(expect.objectContaining({ outOfService: true, totalFineCents: 50000 }));
    expect(requireRole).toHaveBeenCalledWith(["admin", "dispatcher"]);
    expect(addViolation).toHaveBeenCalledWith(expect.anything(), "org_1", "insp_1", expect.objectContaining(VALID));
    expect(logAction).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: "roadside.violation.add", entityType: "RoadsideInspection", entityId: "insp_1", changes: expect.objectContaining({ violationId: "v_1" }) }),
      expect.anything()
    );
  });

  it("400s a dollar STRING fine, a locale-comma fine, a float, a negative, an over-cap value and the parent's rollup keys — before the writer (C-5, C-2)", async () => {
    for (const fineCents of ["$500.00", "500,00", 500.5, -1, 100_000_001, null, ""]) {
      expect((await POST(postRequest({ ...VALID, fineCents }), ctx("insp_1"))).status, String(fineCents)).toBe(400);
    }
    expect((await POST(postRequest({ ...VALID, totalFineCents: 0 }), ctx("insp_1"))).status).toBe(400);
    expect(addViolation).not.toHaveBeenCalled();
  });

  it("returns typed 400 for truncated JSON before the writer", async () => {
    const req = new NextRequest("http://local/api/safety/roadside/insp_1/violations", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: '{"section":',
    });
    const res = await POST(req, ctx("insp_1"));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Invalid JSON" });
    expect(addViolation).not.toHaveBeenCalled();
  });

  it("a readonly/driver session is refused 403 and no write runs", async () => {
    requireRole.mockResolvedValue(NextResponse.json({ error: "Forbidden" }, { status: 403 }) as never);
    expect((await POST(postRequest(VALID), ctx("insp_1"))).status).toBe(403);
    expect(addViolation).not.toHaveBeenCalled();
  });

  it.each([
    ["violations-frozen", 409],
    ["fine-total-overflow", 422],
    ["violation-limit-reached", 422],
    ["not-found", 404],
    ["archived", 409],
  ])("a %s refusal maps to %i and does not log", async (code, status) => {
    addViolation.mockResolvedValue({ ok: false, refusal: { code, status, detail: { totalFineCents: 1 } } });
    const res = await POST(postRequest(VALID), ctx("insp_1"));
    expect(res.status).toBe(status);
    expect(await res.json()).toEqual({ error: code, totalFineCents: 1 });
    expect(logAction).not.toHaveBeenCalled();
  });

  it("a 23503 FK on the write maps to 409 subject-gone, a 40P01 to 503", async () => {
    addViolation.mockRejectedValue(Object.assign(new Error("violates RESTRICT setting of foreign key constraint"), { code: "23503" }));
    expect((await POST(postRequest(VALID), ctx("insp_1"))).status).toBe(409);
    addViolation.mockRejectedValue(Object.assign(new Error("deadlock detected"), { code: "40P01" }));
    expect((await POST(postRequest(VALID), ctx("insp_1"))).status).toBe(503);
  });
});
