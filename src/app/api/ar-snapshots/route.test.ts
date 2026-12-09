import { vi, describe, it, expect, beforeEach } from "vitest";

/**
 * GET /api/ar-snapshots — snapshot history + live collected-$ (P5 #24). Pins:
 *  - role gate (admin/accountant), no query on denial
 *  - collectedCents joins each snapshot month to the live paidDate aggregation
 *  - the paid scan is bounded to paidDate >= the OLDEST snapshot month and only
 *    runs when snapshots exist (zero-noise org = one query, not two)
 */
const session = { orgId: "org1", role: "admin", email: "a@t.com", userId: "u1" };
vi.mock("@/lib/require-role", () => ({ requireRole: vi.fn(async () => session) }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));

const snapshotFindMany = vi.fn(async () => [] as unknown[]);
const financialsFindMany = vi.fn(async () => [] as unknown[]);
vi.mock("@/lib/with-org", () => ({
  withOrg: (_orgId: string, fn: (tx: unknown) => unknown) =>
    fn({ arSnapshot: { findMany: snapshotFindMany }, financials: { findMany: financialsFindMany } }),
}));

import { NextResponse } from "next/server";
import { GET } from "./route";
import { requireRole } from "@/lib/require-role";

const mockRequireRole = requireRole as unknown as ReturnType<typeof vi.fn>;

function snap(monthIso: string, over: Record<string, unknown> = {}) {
  return {
    id: `snap-${monthIso}`,
    monthKey: new Date(monthIso),
    asOf: new Date("2026-08-01T06:00:00Z"),
    currentCents: 1000,
    d31_60Cents: 200,
    d61_90Cents: 0,
    d90plusCents: 50,
    overdueCents: 250,
    totalCents: 1250,
    openInvoiceCount: 3,
    createdAt: new Date("2026-08-01T06:00:00Z"),
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireRole.mockImplementation(async () => session);
  snapshotFindMany.mockResolvedValue([]);
  financialsFindMany.mockResolvedValue([]);
});

describe("auth", () => {
  it("denies below accountant, never querying", async () => {
    mockRequireRole.mockResolvedValue(NextResponse.json({ error: "Forbidden" }, { status: 403 }));
    const res = await GET();
    expect(res.status).toBe(403);
    expect(requireRole).toHaveBeenCalledWith(["admin", "accountant"]);
    expect(snapshotFindMany).not.toHaveBeenCalled();
  });
});

describe("collectedCents", () => {
  it("joins each snapshot month to the live paidDate sum (fallback to grossRate where unrecorded)", async () => {
    snapshotFindMany.mockResolvedValue([snap("2026-07-01T00:00:00Z"), snap("2026-06-01T00:00:00Z")]);
    financialsFindMany.mockResolvedValue([
      { paidDate: new Date("2026-07-10T12:00:00Z"), paidAmountCents: 900_00, grossRate: 1000_00, load: { status: "Delivered", paymentMethod: "BILL" } },
      { paidDate: new Date("2026-07-20T12:00:00Z"), paidAmountCents: null, grossRate: 500_00, load: { status: "Delivered", paymentMethod: "BILL" } },
      { paidDate: new Date("2026-06-05T12:00:00Z"), paidAmountCents: 100_00, grossRate: 100_00, load: { status: "Delivered", paymentMethod: "BILL" } },
      // Off the AR books — must not count.
      { paidDate: new Date("2026-07-11T12:00:00Z"), paidAmountCents: 100_00, grossRate: 100_00, load: { status: "Delivered", paymentMethod: "COD" } },
      { paidDate: new Date("2026-07-12T12:00:00Z"), paidAmountCents: 100_00, grossRate: 100_00, load: { status: "Cancelled", paymentMethod: "BILL" } },
    ]);
    const res = await GET();
    expect(res.status).toBe(200);
    const body = (await res.json()) as { monthKey: string; collectedCents: number }[];
    expect(body[0].collectedCents).toBe(1400_00); // July: 900 recorded + 500 gross-fallback
    expect(body[1].collectedCents).toBe(100_00);
  });

  it("bounds the paid scan to the oldest snapshot month regardless of row order (F8)", async () => {
    // Deliberately UNORDERED — the bound is an explicit min, not a trust in
    // the query's orderBy (flipping it must not zero older months' Collected).
    snapshotFindMany.mockResolvedValue([
      snap("2026-06-01T00:00:00Z"), snap("2026-07-01T00:00:00Z"), snap("2026-05-01T00:00:00Z"),
    ]);
    await GET();
    const where = (financialsFindMany.mock.calls[0] as unknown[])[0] as {
      where: { orgId: string; paidDate: { gte: Date } };
    };
    expect(where.where.orgId).toBe("org1");
    expect(where.where.paidDate.gte.toISOString()).toBe("2026-05-01T00:00:00.000Z");
  });

  it("a month with no payments reads 0 (a real zero, distinct from missing)", async () => {
    snapshotFindMany.mockResolvedValue([snap("2026-07-01T00:00:00Z")]);
    const res = await GET();
    const body = (await res.json()) as { collectedCents: number }[];
    expect(body[0].collectedCents).toBe(0);
  });

  it("skips the paid scan entirely when there are no snapshots (zero-noise org)", async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([]);
    expect(financialsFindMany).not.toHaveBeenCalled();
  });
});
