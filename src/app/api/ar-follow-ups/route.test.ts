import { vi, describe, it, expect, beforeEach } from "vitest";

/**
 * GET /api/ar-follow-ups (R4) — the Agent Inbox "Active pauses" strip's read
 * endpoint. Mirrors agent-config/route.test.ts's shape: requireRole mocked to
 * a fixed session, withOrg passes a fake tx straight through, arFollowUp/
 * customer are spies so we assert the thin route's active-only filter + the
 * join-by-second-query shape (ArFollowUp has no Prisma relation to Customer).
 */
const session = { orgId: "org1", role: "admin", email: "admin@tenant.com", userId: "u1" };

vi.mock("@/lib/require-role", () => ({ requireRole: vi.fn(async () => session) }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));

const findManyFollowUps = vi.fn();
const findManyCustomers = vi.fn();

vi.mock("@/lib/with-org", () => ({
  withOrg: (_orgId: string, fn: (tx: unknown) => unknown) =>
    fn({
      arFollowUp: { findMany: findManyFollowUps },
      customer: { findMany: findManyCustomers },
    }),
}));

import { NextResponse } from "next/server";
import { GET } from "./route";
import { requireRole } from "@/lib/require-role";

const mockRequireRole = requireRole as unknown as ReturnType<typeof vi.fn>;

const ACTIVE_ROW = {
  id: "fu1",
  customerId: "cust1",
  kind: "promise",
  pausedUntil: new Date("2026-07-15T00:00:00.000Z"),
  promisedDate: new Date("2026-07-13T00:00:00.000Z"),
  createdAt: new Date("2026-07-09T00:00:00.000Z"),
};

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireRole.mockImplementation(async () => session);
  findManyFollowUps.mockResolvedValue([ACTIVE_ROW]);
  findManyCustomers.mockResolvedValue([{ id: "cust1", name: "Acme Logistics" }]);
});

describe("GET /api/ar-follow-ups", () => {
  it("403s when requireRole denies (accountant may not view agent internals)", async () => {
    mockRequireRole.mockResolvedValue(NextResponse.json({ error: "Forbidden" }, { status: 403 }));
    const res = await GET();
    expect(res.status).toBe(403);
    expect(findManyFollowUps).not.toHaveBeenCalled();
  });

  it("queries status=active only (positive predicate, no {not:})", async () => {
    await GET();
    expect(findManyFollowUps).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ orgId: "org1", status: "active" }) })
    );
  });

  it("returns the stable shape with the broker name joined in from the second query", async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual([
      {
        id: "fu1",
        customerId: "cust1",
        brokerName: "Acme Logistics",
        kind: "promise",
        pausedUntil: "2026-07-15T00:00:00.000Z",
        promisedDate: "2026-07-13T00:00:00.000Z",
        createdAt: "2026-07-09T00:00:00.000Z",
      },
    ]);
  });

  it("promisedDate is null for a dispute-hold row (no promise date)", async () => {
    findManyFollowUps.mockResolvedValue([{ ...ACTIVE_ROW, kind: "dispute-hold", promisedDate: null }]);
    const res = await GET();
    const body = await res.json();
    expect(body[0].promisedDate).toBeNull();
    expect(body[0].kind).toBe("dispute-hold");
  });

  it("brokerName is null when the customer lookup finds nothing (deleted/edge case)", async () => {
    findManyCustomers.mockResolvedValue([]);
    const res = await GET();
    const body = await res.json();
    expect(body[0].brokerName).toBeNull();
  });

  it("returns an empty array when there are no active follow-ups (and skips the customer lookup)", async () => {
    findManyFollowUps.mockResolvedValue([]);
    const res = await GET();
    const body = await res.json();
    expect(body).toEqual([]);
    expect(findManyCustomers).not.toHaveBeenCalled();
  });

  it("500s cleanly on a DB fault", async () => {
    findManyFollowUps.mockRejectedValue(new Error("connection reset"));
    const res = await GET();
    expect(res.status).toBe(500);
  });
});
