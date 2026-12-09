import { beforeEach, describe, expect, it, vi } from "vitest";

const { session, requireRole, withOrg, replaceLoadVehiclesTx } = vi.hoisted(() => {
  const session = { orgId: "org_1", role: "dispatcher", email: "d@example.com", userId: "user_1" };
  return {
    session,
    requireRole: vi.fn(async () => session),
    withOrg: vi.fn(async (_orgId: string, fn: (tx: unknown) => Promise<unknown>) => fn({})),
    replaceLoadVehiclesTx: vi.fn(),
  };
});

vi.mock("@/lib/require-role", () => ({ requireRole }));
vi.mock("@/lib/with-org", () => ({ withOrg }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));
vi.mock("@/lib/p6/vehicle-writer", () => ({ replaceLoadVehiclesTx }));

import { NextRequest } from "next/server";
import { PUT } from "./route";

/**
 * SAF-4a (R1-F1, C-28): a vehicle cited by a claim (Claim.vehicleId /
 * ClaimDamageLink.vehicleId — status-blind RESTRICT FKs) must never turn a
 * routine VIN-list edit into an opaque 500. hasProtectedEvidence refuses
 * first (PROTECTED_REMOVAL); the catch's isFkViolation mapping is the raw
 * backstop, asserted here with the writer mocked to throw a Prisma P2003.
 */
const params = { params: Promise.resolve({ id: "order_1" }) };
const body = {
  loadId: "load_1",
  expectedOrderUpdatedAt: "2026-08-29T10:00:00.000Z",
  vehicles: [{ id: "veh_keep", vehicleInfo: "2024 Honda Accord", rawVin: "1HGCM82633A004352" }],
};
const put = () =>
  new NextRequest("http://local/api/orders/order_1/vehicles", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

beforeEach(() => {
  vi.clearAllMocks();
  requireRole.mockResolvedValue(session);
  withOrg.mockImplementation(async (_orgId: string, fn: (tx: unknown) => Promise<unknown>) => fn({}));
});

describe("PUT /api/orders/[id]/vehicles — claim-cited vehicles", () => {
  it("the writer's typed PROTECTED_REMOVAL refusal is a 409 (the guard fires before the FK)", async () => {
    replaceLoadVehiclesTx.mockResolvedValue({ ok: false, reason: "PROTECTED_REMOVAL" });
    const res = await PUT(put(), params);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "PROTECTED_REMOVAL" });
  });

  it("a raw FK violation (mocked Prisma P2003) is a typed 409 vehicle_cited_by_claim, never a 500", async () => {
    replaceLoadVehiclesTx.mockRejectedValue({ code: "P2003", message: 'violates foreign key constraint "Claim_orgId_vehicleId_fkey"' });
    const res = await PUT(put(), params);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "vehicle_cited_by_claim" });
  });

  it("the unmapped raw-SQLSTATE shape (23503, the Neon pooler form) maps the same way", async () => {
    replaceLoadVehiclesTx.mockRejectedValue({ code: "23503", message: 'update or delete on table "Vehicle" violates RESTRICT setting of foreign key constraint "ClaimDamageLink_orgId_vehicleId_fkey"' });
    expect((await PUT(put(), params)).status).toBe(409);
  });

  it("an unrelated error is still a 500 (the mapping is narrow)", async () => {
    replaceLoadVehiclesTx.mockRejectedValue(new Error("boom"));
    expect((await PUT(put(), params)).status).toBe(500);
  });
});
