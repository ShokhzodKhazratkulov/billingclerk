import { beforeEach, describe, expect, it, vi } from "vitest";

const { session, requireRole, withOrg, logAction, setUnitArchived, requireFleetAssetWritesEnabledTx } = vi.hoisted(() => {
  const session = { orgId: "org_1", role: "admin", email: "admin@example.com", userId: "user_1" };
  return {
    session,
    requireRole: vi.fn(async () => session),
    withOrg: vi.fn(async (_orgId: string, fn: (tx: unknown) => Promise<unknown>) => fn({})),
    logAction: vi.fn(async () => undefined),
    setUnitArchived: vi.fn(),
    requireFleetAssetWritesEnabledTx: vi.fn(async () => undefined),
  };
});
vi.mock("@/lib/require-role", () => ({ requireRole }));
vi.mock("@/lib/with-org", () => ({ withOrg }));
vi.mock("@/lib/audit", () => ({ logAction }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));
vi.mock("@/lib/fleet/write", () => ({ setUnitArchived }));
vi.mock("@/lib/trips/settings", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/trips/settings")>();
  return { ...actual, requireFleetAssetWritesEnabledTx };
});

import { NextRequest } from "next/server";
import { PATCH } from "./route";

const ctx = (kind: string, id: string) => ({ params: Promise.resolve({ kind, id }) });
const req = (body: unknown) =>
  new NextRequest("http://local/api/fleet/truck/t1/archive", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

beforeEach(() => {
  vi.clearAllMocks();
  requireRole.mockResolvedValue(session);
  withOrg.mockImplementation(async (_orgId: string, fn: (tx: unknown) => Promise<unknown>) => fn({}));
});

describe("PATCH /api/fleet/[kind]/[id]/archive", () => {
  it("is admin-only, takes the fleet-assets gate, and audits fleet.<kind>.archive with the tombstone before/after", async () => {
    setUnitArchived.mockResolvedValue({ ok: true, unit: { id: "t1", archivedAt: "2026-09-07T00:00:00.000Z" }, before: { archivedAt: null } });
    const res = await PATCH(req({ archived: true }), ctx("truck", "t1"));
    expect(res.status).toBe(200);
    expect(requireRole).toHaveBeenCalledWith(["admin"]);
    expect(requireFleetAssetWritesEnabledTx).toHaveBeenCalledWith(expect.anything(), "org_1");
    expect(setUnitArchived).toHaveBeenCalledWith(expect.anything(), "org_1", "truck", "t1", true);
    expect(logAction).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: "fleet.truck.archive", entityType: "Truck", changes: { before: { archivedAt: null }, after: { archivedAt: "2026-09-07T00:00:00.000Z" } } }),
      expect.anything()
    );
  });

  it("audits fleet.<kind>.restore on { archived: false }", async () => {
    setUnitArchived.mockResolvedValue({ ok: true, unit: { id: "tr1", archivedAt: null }, before: { archivedAt: "2026-09-01T00:00:00.000Z" } });
    expect((await PATCH(req({ archived: false }), ctx("trailer", "tr1"))).status).toBe(200);
    expect(logAction).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: "fleet.trailer.restore", entityType: "Trailer" }), expect.anything());
  });

  it("surfaces the refusal's deciding fact (C-18) — the drivers still on the unit", async () => {
    setUnitArchived.mockResolvedValue({ ok: false, refusal: { code: "drivers-assigned", status: 409, detail: { drivers: [{ id: "d1", name: "Jane Doe" }] } } });
    const res = await PATCH(req({ archived: true }), ctx("truck", "t1"));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "drivers-assigned", drivers: [{ id: "d1", name: "Jane Doe" }] });
    expect(logAction).not.toHaveBeenCalled();
  });

  it("400s a malformed body and 404s an unknown kind before the gate", async () => {
    expect((await PATCH(req({ archived: "yes" }), ctx("truck", "t1"))).status).toBe(400);
    expect((await PATCH(req({ archived: true }), ctx("bus", "t1"))).status).toBe(404);
    expect(requireFleetAssetWritesEnabledTx).not.toHaveBeenCalled();
  });
});
