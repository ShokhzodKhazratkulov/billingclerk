import { beforeEach, describe, expect, it, vi } from "vitest";

const { session, requireRole, withOrg, tx, voidInspection, lockInspectionOrder, countLiveClaimsCitingInspection, logAction } = vi.hoisted(() => {
  const session = { orgId: "org_1", role: "admin", email: "a@example.com", userId: "user_1" };
  const tx = {
    loadInspection: { findFirst: vi.fn<() => Promise<{ id: string } | null>>(async () => ({ id: "insp_1" })) },
    inspectionToken: { updateMany: vi.fn(async () => ({ count: 0 })) },
  };
  return {
    session,
    tx,
    requireRole: vi.fn(async () => session),
    withOrg: vi.fn(async (_orgId: string, fn: (t: unknown) => Promise<unknown>) => fn(tx)),
    voidInspection: vi.fn<() => Promise<{ ok: boolean; reason?: string }>>(async () => ({ ok: true })),
    lockInspectionOrder: vi.fn(async () => undefined),
    countLiveClaimsCitingInspection: vi.fn(async () => 0),
    logAction: vi.fn(async () => undefined),
  };
});

vi.mock("@/lib/require-role", () => ({ requireRole }));
vi.mock("@/lib/require-auth", () => ({ requireOrgSession: vi.fn(async () => session) }));
vi.mock("@/lib/with-org", () => ({ withOrg }));
vi.mock("@/lib/audit", () => ({ logAction }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));
vi.mock("@/lib/db", () => ({ default: {} }));
vi.mock("@/lib/inspection", () => ({
  getOrCreateActiveInspection: vi.fn(),
  rotateInspectionToken: vi.fn(),
  VehicleSelectionRequiredError: class extends Error {},
  voidInspection,
}));
vi.mock("@/lib/inspection-core", () => ({ lockInspectionOrder }));
vi.mock("@/lib/claims/claim-evidence-guard", () => ({ countLiveClaimsCitingInspection }));
vi.mock("@/lib/inspection-execution-scope", () => ({ directInspectionExecutionScope: vi.fn() }));

import { NextRequest } from "next/server";
import { PATCH } from "./route";

/**
 * SAF-4a (spec §5.6, §8.3(ii), §12.2): voiding an inspection a LIVE claim
 * cites is refused 409 inspection_cited_by_claim, BEFORE voidInspection —
 * and the guard read runs after the same Order lock voidInspection takes,
 * so a claim being filed concurrently serializes with the void.
 */
const patch = () =>
  new NextRequest("http://local/api/loads/inspections", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id: "insp_1", action: "void", voidReason: "redo" }),
  });

beforeEach(() => {
  vi.clearAllMocks();
  requireRole.mockResolvedValue(session);
  withOrg.mockImplementation(async (_orgId: string, fn: (t: unknown) => Promise<unknown>) => fn(tx));
  countLiveClaimsCitingInspection.mockResolvedValue(0);
  voidInspection.mockResolvedValue({ ok: true });
});

describe("PATCH /api/loads/inspections {action:void} — claim evidence guard", () => {
  it("voids when no live claim cites the inspection, taking the Order lock BEFORE the guard read", async () => {
    const res = await PATCH(patch());
    expect(res.status).toBe(200);
    expect(lockInspectionOrder).toHaveBeenCalledWith("org_1", "insp_1", tx);
    expect(countLiveClaimsCitingInspection).toHaveBeenCalledWith(tx, "org_1", "insp_1");
    expect(lockInspectionOrder.mock.invocationCallOrder[0]).toBeLessThan(countLiveClaimsCitingInspection.mock.invocationCallOrder[0]);
    expect(countLiveClaimsCitingInspection.mock.invocationCallOrder[0]).toBeLessThan(voidInspection.mock.invocationCallOrder[0]);
    expect(voidInspection).toHaveBeenCalledWith("org_1", "insp_1", "redo", tx);
  });

  it("refuses 409 inspection_cited_by_claim when a LIVE claim cites it — voidInspection is never called, no token revoked, no audit row", async () => {
    countLiveClaimsCitingInspection.mockResolvedValue(1);
    const res = await PATCH(patch());
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: "inspection_cited_by_claim" });
    expect(voidInspection).not.toHaveBeenCalled();
    expect(tx.inspectionToken.updateMany).not.toHaveBeenCalled();
    expect(logAction).not.toHaveBeenCalled();
  });

  it("the pre-existing not_found / conflict mapping is unchanged", async () => {
    voidInspection.mockResolvedValue({ ok: false, reason: "conflict" });
    tx.loadInspection.findFirst.mockResolvedValueOnce(null);
    expect((await PATCH(patch())).status).toBe(404);
    tx.loadInspection.findFirst.mockResolvedValueOnce({ id: "insp_1" });
    expect((await PATCH(patch())).status).toBe(409);
  });
});
