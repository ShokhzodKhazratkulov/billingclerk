import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mocks = vi.hoisted(() => ({
  requireRole: vi.fn(),
  fleetEconomics: vi.fn(),
  unitEconomics: vi.fn(),
}));
vi.mock("@/lib/require-role", () => ({ requireRole: mocks.requireRole }));
vi.mock("@/lib/with-org", () => ({ withOrg: vi.fn(async (_org: string, fn: (tx: unknown) => Promise<unknown>) => fn({})) }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));
vi.mock("@/lib/fleet/economics-read", () => ({ fleetEconomics: mocks.fleetEconomics, unitEconomics: mocks.unitEconomics }));

import { GET } from "./route";
import { GET as unitGET } from "../[kind]/[id]/economics/route";
import { FLEET_READ_ROLES } from "@/lib/fleet/route-support";

const org = { orgId: "org1", role: "admin", email: "a@x", userId: "u1" };
const req = (q: string) => new NextRequest(`http://local/api/fleet/economics?${q}`);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireRole.mockResolvedValue(org);
});

describe("GET /api/fleet/economics", () => {
  it("asks for the fleet read grant (driver excluded) and forwards a refusal untouched", async () => {
    mocks.requireRole.mockResolvedValueOnce(NextResponse.json({ error: "Forbidden" }, { status: 403 }));
    expect((await GET(req("from=2026-09-01&to=2026-09-30"))).status).toBe(403);
    expect(mocks.requireRole).toHaveBeenCalledWith(FLEET_READ_ROLES);
    expect(FLEET_READ_ROLES).not.toContain("driver");
  });
  it.each([
    ["missing to", "from=2026-09-01"],
    ["garbage day", "from=2026-09-31&to=2026-09-30"],
    ["from after to", "from=2026-10-01&to=2026-09-30"],
    ["wider than 400 days", "from=2025-01-01&to=2026-09-30"],
    ["unknown key", "from=2026-09-01&to=2026-09-30&truckId=x"],
  ])("400s on %s", async (_n, q) => {
    expect((await GET(req(q))).status).toBe(400);
    expect(mocks.fleetEconomics).not.toHaveBeenCalled();
  });
  it("returns the fold for the validated window", async () => {
    mocks.fleetEconomics.mockResolvedValueOnce({ range: { from: "2026-09-01", to: "2026-09-30" }, units: [], unattributed: {}, totals: {} });
    const res = await GET(req("from=2026-09-01&to=2026-09-30"));
    expect(res.status).toBe(200);
    expect(mocks.fleetEconomics).toHaveBeenCalledWith({}, "org1", { from: "2026-09-01", to: "2026-09-30" });
  });
});

describe("GET /api/fleet/[kind]/[id]/economics", () => {
  const ctx = (kind: string, id: string) => ({ params: Promise.resolve({ kind, id }) });
  it("404s an unknown kind and a unit outside the org", async () => {
    expect((await unitGET(req("from=2026-09-01&to=2026-09-30"), ctx("bus", "x"))).status).toBe(404);
    mocks.unitEconomics.mockResolvedValueOnce(null);
    expect((await unitGET(req("from=2026-09-01&to=2026-09-30"), ctx("truck", "x"))).status).toBe(404);
  });
  it("returns the unit row", async () => {
    mocks.unitEconomics.mockResolvedValueOnce({ id: "t1", kind: "truck" });
    const res = await unitGET(req("from=2026-09-01&to=2026-09-30"), ctx("truck", "t1"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ row: { id: "t1", kind: "truck" } });
    expect(mocks.unitEconomics).toHaveBeenCalledWith({}, "org1", "truck", "t1", { from: "2026-09-01", to: "2026-09-30" });
  });
});
