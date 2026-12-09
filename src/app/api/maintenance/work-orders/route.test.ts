import { beforeEach, describe, expect, it, vi } from "vitest";

const { session, requireRole, withOrg, logAction, listWorkOrders, createWorkOrder, requireFleetAssetWritesEnabledTx } = vi.hoisted(() => {
  const session = { orgId: "org_1", role: "admin", email: "a@example.com", userId: "user_1" };
  return {
    session,
    requireRole: vi.fn(async () => session),
    withOrg: vi.fn(async (_orgId: string, fn: (tx: unknown) => Promise<unknown>) => fn({})),
    logAction: vi.fn(async () => undefined),
    listWorkOrders: vi.fn(),
    createWorkOrder: vi.fn(),
    requireFleetAssetWritesEnabledTx: vi.fn(async () => undefined),
  };
});
vi.mock("@/lib/require-role", () => ({ requireRole }));
vi.mock("@/lib/with-org", () => ({ withOrg }));
vi.mock("@/lib/audit", () => ({ logAction }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));
vi.mock("@/lib/maintenance/read", () => ({ listWorkOrders }));
vi.mock("@/lib/maintenance/write", () => ({ createWorkOrder }));
vi.mock("@/lib/trips/settings", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/trips/settings")>();
  return { ...actual, requireFleetAssetWritesEnabledTx };
});

import { NextRequest, NextResponse } from "next/server";
import { FleetAssetsDisabledError } from "@/lib/trips/settings";
import { GET, POST } from "./route";

const post = (body: unknown) => new NextRequest("http://local/api/maintenance/work-orders", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

beforeEach(() => {
  vi.clearAllMocks();
  requireRole.mockResolvedValue(session);
  withOrg.mockImplementation(async (_orgId: string, fn: (tx: unknown) => Promise<unknown>) => fn({}));
});

describe("GET /api/maintenance/work-orders", () => {
  it("pins the office read roles and passes the parsed query (take default 100, includeVoided off)", async () => {
    listWorkOrders.mockResolvedValue({ items: [], nextCursor: null });
    const res = await GET(new NextRequest("http://local/api/maintenance/work-orders?status=Open&truckId=t1"));
    expect(res.status).toBe(200);
    expect(requireRole).toHaveBeenCalledWith(["admin", "dispatcher", "accountant", "readonly"]);
    expect(listWorkOrders).toHaveBeenCalledWith(expect.anything(), "org_1", expect.objectContaining({ status: "Open", truckId: "t1", take: 100, includeVoided: false }));
  });
  it("400s an unknown status or a stray query key", async () => {
    expect((await GET(new NextRequest("http://local/api/maintenance/work-orders?status=Archived"))).status).toBe(400);
    expect((await GET(new NextRequest("http://local/api/maintenance/work-orders?foo=1"))).status).toBe(400);
  });
  it("a driver-role session is refused before the reader", async () => {
    requireRole.mockResolvedValue(NextResponse.json({ error: "Forbidden" }, { status: 403 }) as never);
    expect((await GET(new NextRequest("http://local/x"))).status).toBe(403);
    expect(listWorkOrders).not.toHaveBeenCalled();
  });
});

describe("POST /api/maintenance/work-orders", () => {
  const body = { truckId: "t1", openedOn: "2026-09-07", summary: "Brakes", lines: [{ kind: "Part", description: "Pads", quantityHundredths: 200, unitCents: 4500 }] };
  it("creates under requireRole(['admin','dispatcher']) + the fleet-assets gate, audits, returns 201", async () => {
    createWorkOrder.mockResolvedValue({ ok: true, order: { id: "wo_1", number: "WO-00001", truckId: "t1", trailerId: null, totalCents: 9000 } });
    const res = await POST(post(body));
    expect(res.status).toBe(201);
    expect(requireRole).toHaveBeenCalledWith(["admin", "dispatcher"]);
    expect(requireFleetAssetWritesEnabledTx).toHaveBeenCalledWith(expect.anything(), "org_1");
    expect(createWorkOrder).toHaveBeenCalledWith(expect.anything(), "org_1", { userId: "user_1", email: "a@example.com" }, expect.objectContaining({ truckId: "t1", summary: "Brakes" }));
    expect(logAction).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: "maintenance.workOrder.create", entityType: "WorkOrder", entityId: "wo_1", changes: expect.objectContaining({ number: "WO-00001", totalCents: 9000, lines: 1 }) }), expect.anything());
  });
  it("400s status / totalCents / number in the body and a body naming both units (C-2), never reaching the writer", async () => {
    for (const bad of [{ ...body, status: "Completed" }, { ...body, totalCents: 1 }, { ...body, number: "WO-1" }, { ...body, trailerId: "tr1" }, { ...body, lines: [{ kind: "Part", description: "x", unitCents: "45.00" }] }]) {
      expect((await POST(post(bad))).status).toBe(400);
    }
    expect(createWorkOrder).not.toHaveBeenCalled();
  });
  it("maps the fleet-assets switch to 403 and writer refusals to their status", async () => {
    requireFleetAssetWritesEnabledTx.mockRejectedValueOnce(new FleetAssetsDisabledError());
    const off = await POST(post(body));
    expect(off.status).toBe(403);
    expect((await off.json()).code).toBe("FLEET_ASSETS_DISABLED");
    createWorkOrder.mockResolvedValue({ ok: false, refusal: { code: "truck-not-found", status: 404 } });
    expect((await POST(post(body))).status).toBe(404);
    expect(logAction).not.toHaveBeenCalled();
  });
});
