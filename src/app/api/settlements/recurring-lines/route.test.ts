import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const session = { orgId: "org1", role: "dispatcher", email: "d@example.com", userId: "u1" };
const requireRole = vi.fn(async (...args: [string[]]) => { void args; return session; });
const withOrg = vi.fn();
const logActionCritical = vi.fn(async (...args: [unknown, unknown, unknown]) => { void args; });

vi.mock("@/lib/require-role", () => ({ requireRole: (roles: string[]) => requireRole(roles) }));
vi.mock("@/lib/with-org", () => ({ withOrg: (orgId: string, callback: unknown) => withOrg(orgId, callback) }));
vi.mock("@/lib/audit-critical", () => ({
  logActionCritical: (actor: unknown, entry: unknown, tx: unknown) =>
    logActionCritical(actor, entry, tx),
}));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));
vi.mock("@/lib/db", () => ({ default: {} }));

import { PATCH } from "./route";

function request(over: Record<string, unknown> = {}) {
  return new NextRequest("http://x/api/settlements/recurring-lines", {
    method: "PATCH",
    body: JSON.stringify({
      settlementId: "stmt1",
      lineId: "line1",
      expectedVersion: 2,
      waived: true,
      reason: "Truck was in the shop",
      ...over,
    }),
  });
}

function install(options: { status?: string; version?: number; sourceType?: string; snapshot?: unknown } = {}) {
  let settlementReads = 0;
  const lineUpdate = vi.fn(async () => ({}));
  const settlementUpdate = vi.fn(async () => ({}));
  const tx = {
    $queryRaw: vi.fn(async () => [{ id: "stmt1" }]),
    settlement: {
      findFirst: vi.fn(async () => {
        settlementReads += 1;
        if (settlementReads === 1) {
          return { id: "stmt1", status: options.status ?? "Draft", version: options.version ?? 2 };
        }
        return {
          id: "stmt1",
          status: "Draft",
          version: 3,
          ledgerVersion: null,
          lines: [{ kind: "deduction", amountCents: 25_00, waivedAt: new Date() }],
          driver: { name: "Pat" },
        };
      }),
      update: settlementUpdate,
    },
    settlementLine: {
      findFirst: vi.fn(async () => ({
        id: "line1",
        sourceType: options.sourceType ?? "recurring",
        sourceSnapshot: options.snapshot ?? {
          version: 1,
          category: "Equipment",
          flatCents: 25_00,
          perMileCents: 0,
          loadedMiles: 0,
        },
      })),
      update: lineUpdate,
    },
  };
  withOrg.mockImplementation((_orgId: string, callback: (client: typeof tx) => unknown) => callback(tx));
  return { tx, lineUpdate, settlementUpdate };
}

beforeEach(() => vi.clearAllMocks());

describe("PATCH /api/settlements/recurring-lines", () => {
  it("waives only a generated recurring line and increments Draft version", async () => {
    const h = install();
    const response = await PATCH(request());
    expect(response.status).toBe(200);
    expect(h.lineUpdate).toHaveBeenCalledWith({
      where: { id: "line1" },
      data: { waivedAt: expect.any(Date), waivedReason: "Truck was in the shop" },
    });
    expect(h.settlementUpdate).toHaveBeenCalledWith(expect.objectContaining({ data: { version: 3 } }));
    expect(logActionCritical).toHaveBeenCalledWith(
      session,
      expect.objectContaining({ action: "settlement.recurring.waive", entityId: "line1" }),
      h.tx
    );
  });

  it("returns no success when the waiver audit fails, so the transaction rolls back", async () => {
    const h = install();
    logActionCritical.mockRejectedValueOnce(new Error("audit unavailable"));

    const response = await PATCH(request());

    expect(response.status).toBe(500);
    expect(h.lineUpdate).toHaveBeenCalled();
    expect(h.settlementUpdate).toHaveBeenCalled();
    expect(h.tx.settlement.findFirst).toHaveBeenCalledTimes(1);
  });

  it("restores the charge by clearing both waiver fields", async () => {
    const h = install();
    const response = await PATCH(request({ waived: false, reason: "Charge applies after review" }));
    expect(response.status).toBe(200);
    expect(h.lineUpdate).toHaveBeenCalledWith({
      where: { id: "line1" },
      data: { waivedAt: null, waivedReason: null },
    });
  });

  it("rejects finalized, stale, or non-recurring edits server-side", async () => {
    install({ status: "Finalized" });
    expect((await PATCH(request())).status).toBe(409);
    install({ version: 3 });
    expect((await PATCH(request())).status).toBe(409);
    install({ sourceType: "manual" });
    expect((await PATCH(request())).status).toBe(403);
  });
});
