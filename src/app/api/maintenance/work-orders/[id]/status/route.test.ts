import { beforeEach, describe, expect, it, vi } from "vitest";

const { session, requireRole, withOrg, logAction, transitionWorkOrder, requireFleetAssetWritesEnabledTx } = vi.hoisted(() => {
  const session = { orgId: "org_1", role: "dispatcher", email: "d@example.com", userId: "user_1" };
  return {
    session,
    requireRole: vi.fn(async () => session),
    withOrg: vi.fn(async (_orgId: string, fn: (tx: unknown) => Promise<unknown>) => fn({})),
    logAction: vi.fn(async () => undefined),
    transitionWorkOrder: vi.fn(),
    requireFleetAssetWritesEnabledTx: vi.fn(async () => undefined),
  };
});
vi.mock("@/lib/require-role", () => ({ requireRole }));
vi.mock("@/lib/with-org", () => ({ withOrg }));
vi.mock("@/lib/audit", () => ({ logAction }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));
vi.mock("@/lib/maintenance/write", () => ({ transitionWorkOrder }));
vi.mock("@/lib/trips/settings", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/trips/settings")>();
  return { ...actual, requireFleetAssetWritesEnabledTx };
});

import { NextRequest } from "next/server";
import { POST } from "./route";

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const req = (body: unknown) => new NextRequest("http://local/api/maintenance/work-orders/wo_1/status", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

beforeEach(() => {
  vi.clearAllMocks();
  requireRole.mockResolvedValue({ ...session, role: "dispatcher" });
  withOrg.mockImplementation(async (_orgId: string, fn: (tx: unknown) => Promise<unknown>) => fn({}));
});

describe("POST /api/maintenance/work-orders/[id]/status", () => {
  it("a dispatcher may complete: the writer runs under the fleet-assets gate and the audit names the repaired defects", async () => {
    transitionWorkOrder.mockResolvedValue({ ok: true, order: { id: "wo_1", status: "Completed", completedOn: "2026-09-07T00:00:00.000Z", odometerAtClose: 120500, voidReason: null }, before: "InProgress", repairedDefectIds: ["d1", "d2"] });
    const res = await POST(req({ action: "complete", odometerAtClose: 120500 }), ctx("wo_1"));
    expect(res.status).toBe(200);
    expect(requireRole).toHaveBeenCalledWith(["admin", "dispatcher"]);
    expect(requireFleetAssetWritesEnabledTx).toHaveBeenCalledWith(expect.anything(), "org_1");
    expect(transitionWorkOrder).toHaveBeenCalledWith(expect.anything(), "org_1", { userId: "user_1", email: "d@example.com" }, "wo_1", expect.objectContaining({ action: "complete", odometerAtClose: 120500 }));
    expect(logAction).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: "maintenance.workOrder.complete", changes: expect.objectContaining({ before: { status: "InProgress" }, repairedDefectIds: ["d1", "d2"] }) }), expect.anything());
    expect((await res.json()).repairedDefectIds).toEqual(["d1", "d2"]);
  });

  it("void and reopen are refused 403 for a dispatcher BEFORE the writer (body-dependent gate, C-2); admin and owner pass", async () => {
    for (const action of ["void", "reopen"] as const) {
      const res = await POST(req({ action, ...(action === "void" ? { voidReason: "dup" } : {}) }), ctx("wo_1"));
      expect(res.status, action).toBe(403);
    }
    expect(transitionWorkOrder).not.toHaveBeenCalled();
    transitionWorkOrder.mockResolvedValue({ ok: true, order: { id: "wo_1", status: "Voided", completedOn: null, odometerAtClose: null, voidReason: "dup" }, before: "Open", repairedDefectIds: [] });
    requireRole.mockResolvedValue({ ...session, role: "admin" });
    expect((await POST(req({ action: "void", voidReason: "dup" }), ctx("wo_1"))).status).toBe(200);
    requireRole.mockResolvedValue({ ...session, role: "owner" });
    expect((await POST(req({ action: "void", voidReason: "dup" }), ctx("wo_1"))).status).toBe(200);
  });

  it("400s a void without a reason and an unknown action; maps illegal-transition to 409 without auditing", async () => {
    expect((await POST(req({ action: "void" }), ctx("wo_1"))).status).toBe(400);
    expect((await POST(req({ action: "close" }), ctx("wo_1"))).status).toBe(400);
    transitionWorkOrder.mockResolvedValue({ ok: false, refusal: { code: "illegal-transition", status: 409, detail: { status: "Voided", action: "start" } } });
    const res = await POST(req({ action: "start" }), ctx("wo_1"));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "illegal-transition", status: "Voided", action: "start" });
    expect(logAction).not.toHaveBeenCalled();
  });
});
