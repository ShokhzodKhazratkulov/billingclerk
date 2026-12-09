import { beforeEach, describe, expect, it, vi } from "vitest";

const { session, requireRole, withOrg, logAction, updateViolation, removeViolation } = vi.hoisted(() => {
  const session = { orgId: "org_1", role: "admin", email: "admin@example.com", userId: "user_1" };
  return {
    session,
    requireRole: vi.fn(async () => session),
    withOrg: vi.fn(async (_orgId: string, fn: (tx: unknown) => Promise<unknown>) => fn({})),
    logAction: vi.fn(async () => undefined),
    updateViolation: vi.fn(),
    removeViolation: vi.fn(),
  };
});
vi.mock("@/lib/require-role", () => ({ requireRole }));
vi.mock("@/lib/with-org", () => ({ withOrg }));
vi.mock("@/lib/audit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/audit")>();
  return { ...actual, logAction };
});
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));
vi.mock("@/lib/roadside/write", () => ({ updateViolation, removeViolation }));

import { NextRequest, NextResponse } from "next/server";
import { DELETE, PATCH } from "./route";

const ctx = () => ({ params: Promise.resolve({ id: "insp_1", violationId: "v_1" }) });
const request = (method: string, body?: unknown) =>
  new NextRequest("http://local/api/safety/roadside/insp_1/violations/v_1", {
    method,
    ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  });
const forbidden = () => NextResponse.json({ error: "Forbidden" }, { status: 403 }) as never;

beforeEach(() => {
  vi.clearAllMocks();
  requireRole.mockResolvedValue(session);
  withOrg.mockImplementation(async (_orgId: string, fn: (tx: unknown) => Promise<unknown>) => fn({}));
});

describe("PATCH /api/safety/roadside/[id]/violations/[violationId]", () => {
  it("pins requireRole(['admin','dispatcher']), delegates (inspection id FIRST — the lock order's key), and audits the fine diff through moneyEditChanges", async () => {
    updateViolation.mockResolvedValue({
      ok: true,
      before: { id: "v_1", fineCents: 50000, outOfService: true },
      violation: { id: "v_1", fineCents: 5000, outOfService: true },
      inspection: { id: "insp_1", outOfService: true, totalFineCents: 5000 },
    });
    const res = await PATCH(request("PATCH", { fineCents: 5000 }), ctx());
    expect(res.status).toBe(200);
    expect(requireRole).toHaveBeenCalledWith(["admin", "dispatcher"]);
    expect(updateViolation).toHaveBeenCalledWith(expect.anything(), "org_1", "insp_1", "v_1", { fineCents: 5000 });
    expect(logAction).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: "roadside.violation.update",
        entityType: "RoadsideInspection",
        entityId: "insp_1",
        changes: expect.objectContaining({ violationId: "v_1", before: { fineCents: 50000 }, after: { fineCents: 5000 } }),
      }),
      expect.anything()
    );
  });

  it("400s an empty patch, a dollar-string fine and a rollup key before the writer", async () => {
    expect((await PATCH(request("PATCH", {}), ctx())).status).toBe(400);
    expect((await PATCH(request("PATCH", { fineCents: "$5.00" }), ctx())).status).toBe(400);
    expect((await PATCH(request("PATCH", { totalFineCents: 0 }), ctx())).status).toBe(400);
    expect(updateViolation).not.toHaveBeenCalled();
  });

  it("returns typed 400 for truncated JSON before the writer", async () => {
    const req = new NextRequest("http://local/api/safety/roadside/insp_1/violations/v_1", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: '{"fineCents":',
    });
    const res = await PATCH(req, ctx());
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Invalid JSON" });
    expect(updateViolation).not.toHaveBeenCalled();
  });

  it.each([
    ["violations-frozen", 409],
    ["not-found", 404],
    ["fine-total-overflow", 422],
    ["correction-date-required", 422],
  ])("a %s refusal maps to %i", async (code, status) => {
    updateViolation.mockResolvedValue({ ok: false, refusal: { code, status } });
    const res = await PATCH(request("PATCH", { fineCents: 0 }), ctx());
    expect(res.status).toBe(status);
    expect((await res.json()).error).toBe(code);
    expect(logAction).not.toHaveBeenCalled();
  });

  it("a driver-role session is refused 403 before the writer", async () => {
    requireRole.mockResolvedValue(forbidden());
    expect((await PATCH(request("PATCH", { fineCents: 0 }), ctx())).status).toBe(403);
    expect(updateViolation).not.toHaveBeenCalled();
  });
});

describe("DELETE /api/safety/roadside/[id]/violations/[violationId]", () => {
  it("pins requireRole(['admin','dispatcher']), delegates, returns { success, inspection } with the fresh rollup and logs the removed line", async () => {
    removeViolation.mockResolvedValue({
      ok: true,
      removed: { id: "v_1", section: "393.75(a)(1)", outOfService: true, fineCents: 50000 },
      inspection: { id: "insp_1", outOfService: false, totalFineCents: 0 },
    });
    const res = await DELETE(request("DELETE"), ctx());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true, inspection: expect.objectContaining({ totalFineCents: 0 }) });
    expect(requireRole).toHaveBeenCalledWith(["admin", "dispatcher"]);
    expect(removeViolation).toHaveBeenCalledWith(expect.anything(), "org_1", "insp_1", "v_1");
    expect(logAction).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: "roadside.violation.remove" }), expect.anything());
  });

  it("not-found → 404, violations-frozen → 409, and a 23514 thrown by the DB → 409 stamp-invariant", async () => {
    removeViolation.mockResolvedValue({ ok: false, refusal: { code: "not-found", status: 404 } });
    expect((await DELETE(request("DELETE"), ctx())).status).toBe(404);
    removeViolation.mockResolvedValue({ ok: false, refusal: { code: "violations-frozen", status: 409 } });
    expect((await DELETE(request("DELETE"), ctx())).status).toBe(409);
    removeViolation.mockRejectedValue(Object.assign(new Error("violates check constraint"), { code: "23514" }));
    const res = await DELETE(request("DELETE"), ctx());
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe("stamp-invariant");
  });
});
