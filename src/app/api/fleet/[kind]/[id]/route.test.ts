import { beforeEach, describe, expect, it, vi } from "vitest";

const { session, requireRole, withOrg, logAction, readUnit, updateUnit, listExpiringDocuments, requireFleetAssetWritesEnabledTx } = vi.hoisted(() => {
  const session = { orgId: "org_1", role: "admin", email: "admin@example.com", userId: "user_1" };
  return {
    session,
    requireRole: vi.fn(async () => session),
    withOrg: vi.fn(async (_orgId: string, fn: (tx: unknown) => Promise<unknown>) => fn({})),
    logAction: vi.fn(async () => undefined),
    readUnit: vi.fn(),
    updateUnit: vi.fn(),
    listExpiringDocuments: vi.fn(async (): Promise<{ rows: Array<Record<string, unknown>>; truncated: boolean }> => ({ rows: [], truncated: false })),
    requireFleetAssetWritesEnabledTx: vi.fn(async () => undefined),
  };
});
vi.mock("@/lib/require-role", () => ({ requireRole }));
vi.mock("@/lib/with-org", () => ({ withOrg }));
vi.mock("@/lib/audit", () => ({ logAction }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));
vi.mock("@/lib/fleet/read", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/fleet/read")>();
  return { ...actual, readUnit };
});
vi.mock("@/lib/fleet/write", () => ({ updateUnit }));
vi.mock("@/lib/compliance-expiring", () => ({ listExpiringDocuments }));
vi.mock("@/lib/trips/settings", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/trips/settings")>();
  return { ...actual, requireFleetAssetWritesEnabledTx };
});

import { NextRequest, NextResponse } from "next/server";
import { FleetAssetsDisabledError } from "@/lib/trips/settings";
import { GET, PATCH } from "./route";

const ctx = (kind: string, id: string) => ({ params: Promise.resolve({ kind, id }) });
const patchRequest = (body: unknown) =>
  new NextRequest("http://local/api/fleet/truck/t1", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const forbidden = () => NextResponse.json({ error: "Forbidden" }, { status: 403 }) as never;

beforeEach(() => {
  vi.clearAllMocks();
  requireRole.mockResolvedValue(session);
  withOrg.mockImplementation(async (_orgId: string, fn: (tx: unknown) => Promise<unknown>) => fn({}));
  listExpiringDocuments.mockResolvedValue({ rows: [], truncated: false });
});

describe("GET /api/fleet/[kind]/[id]", () => {
  it("pins the office read roles and merges the unit's documents-due fold", async () => {
    readUnit.mockResolvedValue({ kind: "truck", unit: { id: "t1", unitNumber: "101" }, derived: { drivers: [], openDefects: 0 }, inspections: { last30Days: 0, last: null, latestOdometer: null } });
    listExpiringDocuments.mockResolvedValue({ rows: [
      { subjectType: "Truck", subjectId: "t1", daysLeft: -3 }, { subjectType: "Truck", subjectId: "t1", daysLeft: 10 }, { subjectType: "Trailer", subjectId: "x", daysLeft: 1 },
    ], truncated: false });
    const res = await GET(new NextRequest("http://local/x"), ctx("truck", "t1"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.docs).toEqual({ due: 1, expired: 1 });
    expect(body.unit.unitNumber).toBe("101");
    expect(requireRole).toHaveBeenCalledWith(["admin", "dispatcher", "accountant", "readonly"]);
    expect(readUnit).toHaveBeenCalledWith(expect.anything(), "org_1", "truck", "t1");
  });

  it("404s a cross-org / missing id and an unknown kind segment identically (C-6)", async () => {
    readUnit.mockResolvedValue(null);
    expect((await GET(new NextRequest("http://local/x"), ctx("truck", "other"))).status).toBe(404);
    expect((await GET(new NextRequest("http://local/x"), ctx("bus", "t1"))).status).toBe(404);
    expect(readUnit).toHaveBeenCalledTimes(1);
  });

  it("a driver-role session is refused before the reader", async () => {
    requireRole.mockResolvedValue(forbidden());
    expect((await GET(new NextRequest("http://local/x"), ctx("truck", "t1"))).status).toBe(403);
    expect(readUnit).not.toHaveBeenCalled();
  });
});

describe("PATCH /api/fleet/[kind]/[id]", () => {
  it("pins requireRole(['admin','dispatcher']), takes the fleet-assets gate, delegates the parsed patch and audits before/after", async () => {
    updateUnit.mockResolvedValue({ ok: true, unit: { id: "t1", make: "Peterbilt" }, before: { make: null } });
    const res = await PATCH(patchRequest({ make: "Peterbilt" }), ctx("truck", "t1"));
    expect(res.status).toBe(200);
    expect(requireRole).toHaveBeenCalledWith(["admin", "dispatcher"]);
    expect(requireFleetAssetWritesEnabledTx).toHaveBeenCalledWith(expect.anything(), "org_1");
    expect(updateUnit).toHaveBeenCalledWith(expect.anything(), "org_1", "truck", "t1", { make: "Peterbilt" });
    expect(logAction).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: "fleet.truck.update", entityType: "Truck", entityId: "t1", changes: { before: { make: null }, after: { make: "Peterbilt" } } }),
      expect.anything()
    );
  });

  it("400s archivedAt / unknown keys / an empty patch without touching the writer (C-2)", async () => {
    for (const body of [{ archivedAt: null }, { nominalVehicleCapacity: 9 }, {}]) {
      expect((await PATCH(patchRequest(body), ctx("truck", "t1"))).status).toBe(400);
    }
    expect((await PATCH(new NextRequest("http://local/x", { method: "PATCH", body: "{not json" }), ctx("truck", "t1"))).status).toBe(400);
    expect(updateUnit).not.toHaveBeenCalled();
  });

  it("maps writer refusals to their status and does not audit", async () => {
    updateUnit.mockResolvedValue({ ok: false, refusal: { code: "unit-number-conflict", status: 409 } });
    const res = await PATCH(patchRequest({ unitNumber: "102" }), ctx("trailer", "tr1"));
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe("unit-number-conflict");
    expect(logAction).not.toHaveBeenCalled();
  });

  it("maps the org-level fleet-assets switch to 403 FLEET_ASSETS_DISABLED like POST /api/fleet", async () => {
    requireFleetAssetWritesEnabledTx.mockRejectedValueOnce(new FleetAssetsDisabledError());
    const res = await PATCH(patchRequest({ make: "x" }), ctx("truck", "t1"));
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe("FLEET_ASSETS_DISABLED");
    expect(updateUnit).not.toHaveBeenCalled();
  });
});
