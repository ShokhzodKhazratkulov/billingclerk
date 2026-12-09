import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * SAF-4a/SAF-6 (C-28): DELETE /api/loads meets status-blind Claim/Accident
 * RESTRICTs. The typed blocker fires first; this pins the belt under its
 * braces: adapter-shaped PG18 failures are a truthful count-free 409, never a
 * fabricated count and never a 500. Lives in its own file because
 * src/app/api/loads/route.test.ts is pinned at 956 LOC (check-loc ratchet).
 */
const session = { orgId: "org1", role: "admin", email: "admin@tenant.com", userId: "u1" };
const auditWriter = vi.hoisted(() => vi.fn(async () => {}));
const deleteDraftLegacyLoadTx = vi.hoisted(() => vi.fn());

vi.mock("@/lib/require-role", () => ({ requireRole: vi.fn(async () => session) }));
vi.mock("@/lib/require-auth", () => ({ requireOrgSession: vi.fn(async () => session) }));
vi.mock("@/lib/audit-critical", () => ({ logActionCritical: auditWriter }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));
vi.mock("@/lib/p6/legacy-sync", () => ({
  deleteDraftLegacyLoadTx,
  syncLegacyLoadAggregateTx: vi.fn(async () => ({ orderId: "p6o_load1", vehicleCount: 1, hasFinancials: true })),
}));
vi.mock("@/lib/with-org", () => ({
  withOrg: vi.fn(async (_o: string, fn: (tx: unknown) => unknown) => fn({})),
}));

import { NextRequest } from "next/server";
import { DELETE } from "./route";

const del = () => new NextRequest("http://local/api/loads?id=load1", { method: "DELETE" });

beforeEach(() => vi.clearAllMocks());

describe("DELETE /api/loads — retained-history RESTRICT surfacing", () => {
  it("the blocker's typed HAS_EVIDENCE refusal names the claim count (409)", async () => {
    deleteDraftLegacyLoadTx.mockResolvedValue({
      ok: false,
      reason: "HAS_EVIDENCE",
      blockers: { invoice: false, settlement: false, inspections: 0, checkins: 0, documents: 0, dunningEvents: 0, claims: 1, accidents: 0 },
    });
    const res = await DELETE(del());
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: expect.stringMatching(/has 1 claim\./) }); // no code: the blocker refused
    expect(auditWriter).not.toHaveBeenCalled();
  });

  it("a raw FK violation (mocked Prisma P2003) is a truthful count-free 409, never a 500", async () => {
    deleteDraftLegacyLoadTx.mockRejectedValue({ code: "P2003", message: 'violates foreign key constraint "Claim_orgId_loadId_fkey"' });
    const res = await DELETE(del());
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: expect.stringMatching(/claim or accident history/), code: "retained_history_restrict_fk" });
  });

  it("maps PostgreSQL 18's code-less wrapped RESTRICT shape through the shared FK classifier", async () => {
    deleteDraftLegacyLoadTx.mockRejectedValue({
      message: 'update or delete on table "Load" violates RESTRICT setting of foreign key constraint "Accident_orgId_loadId_fkey"',
    });
    const res = await DELETE(del());
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      error: expect.stringMatching(/claim or accident history/),
      code: "retained_history_restrict_fk",
    });
  });

  it("the unmapped raw-SQLSTATE shape (23503) maps the same way; an unrelated error stays a 500", async () => {
    deleteDraftLegacyLoadTx.mockRejectedValue({ code: "23503", message: 'update or delete on table "Load" violates RESTRICT setting of foreign key constraint "Claim_orgId_loadId_fkey"' });
    expect((await DELETE(del())).status).toBe(409);
    deleteDraftLegacyLoadTx.mockRejectedValue(new Error("boom"));
    expect((await DELETE(del())).status).toBe(500);
  });
});
