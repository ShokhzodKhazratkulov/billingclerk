import { beforeEach, describe, expect, it, vi } from "vitest";

const session = { orgId: "org1", role: "dispatcher", email: "ops@org.com", userId: "u1" };
const requireRole = vi.fn<(_allowed: unknown) => Promise<unknown>>(async () => session);
vi.mock("@/lib/require-role", () => ({ requireRole: (allowed: unknown) => requireRole(allowed) }));

const findMany = vi.fn<(_args?: unknown) => Promise<unknown[]>>();
type AuditTx = { auditLog: { findMany: typeof findMany } };
type WithOrgCallback = (tx: AuditTx) => unknown;
const withOrg = vi.fn((_orgId: string, fn: WithOrgCallback) =>
  fn({ auditLog: { findMany } })
);
vi.mock("@/lib/with-org", () => ({ withOrg: (orgId: string, fn: WithOrgCallback) => withOrg(orgId, fn) }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));

import { NextRequest, NextResponse } from "next/server";
import { GET } from "./route";

function req(query = "") {
  return new NextRequest(`http://x/api/jobs/activity${query}`);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-08-12T12:00:00.000Z"));
  requireRole.mockResolvedValue(session as unknown);
  findMany.mockResolvedValue([]);
});

describe("GET /api/jobs/activity", () => {
  it("role-gates to operator roles with owner bypass handled by requireRole", async () => {
    requireRole.mockResolvedValue(NextResponse.json({ error: "Forbidden" }, { status: 403 }) as unknown);
    const res = await GET(req());
    expect(res.status).toBe(403);
    expect(requireRole).toHaveBeenCalledWith(["admin", "dispatcher", "accountant"]);
    expect(withOrg).not.toHaveBeenCalled();
  });

  it("queries AuditLog inside withOrg with explicit org scope, bounded window, and stable ordering", async () => {
    const res = await GET(req("?days=7&take=500"));
    expect(res.status).toBe(200);
    expect(withOrg).toHaveBeenCalledWith("org1", expect.any(Function));
    expect(findMany).toHaveBeenCalledTimes(1);

    const args = findMany.mock.calls[0][0] as {
      where: { orgId: string; createdAt: { gte: Date }; AND?: unknown[] };
      orderBy: Array<Record<string, "desc">>;
      take: number;
      select: Record<string, boolean>;
    };
    expect(args.where.orgId).toBe("org1");
    expect(args.where.createdAt.gte.toISOString()).toBe("2026-08-05T12:00:00.000Z");
    expect(args.orderBy).toEqual([{ createdAt: "desc" }, { id: "desc" }]);
    expect(args.take).toBe(201);
    expect(args.select).toEqual({
      id: true,
      action: true,
      entityType: true,
      entityId: true,
      userEmail: true,
      role: true,
      changes: true,
      route: true,
      createdAt: true,
    });
    expect(args.select.ip).toBeUndefined();
    expect(args.select.userAgent).toBeUndefined();
    expect(args.select.userId).toBeUndefined();
  });

  it("rejects unsupported day ranges instead of accidentally widening the read", async () => {
    const res = await GET(req("?days=999"));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "days must be one of 7, 30, 90, 365, or all" });
    expect(withOrg).not.toHaveBeenCalled();
  });

  it("supports permanent-history reads without adding an artificial date cutoff", async () => {
    const res = await GET(req("?days=all"));
    expect(res.status).toBe(200);
    const args = findMany.mock.calls[0][0] as { where: Record<string, unknown> };
    expect(args.where).toEqual({ orgId: "org1" });
    expect(await res.json()).toMatchObject({ days: "all" });
  });

  it("returns only the narrow activity contract, never IP/user-agent/user ids", async () => {
    findMany.mockResolvedValue([
      {
        id: "a1",
        action: "job.retry",
        entityType: "IngestionJob",
        entityId: "job1",
        userEmail: "ops@org.com",
        role: "dispatcher",
        changes: "{\"after\":{\"status\":\"Pending\"}}",
        route: "POST /api/jobs/retry",
        createdAt: new Date("2026-08-12T11:59:00.000Z"),
        ip: "203.0.113.10",
        userAgent: "browser",
        userId: "u1",
      },
    ]);

    const res = await GET(req());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      days: 30,
      limit: 100,
      hasMore: false,
      nextCursor: null,
      activity: [{
        id: "a1",
        action: "job.retry",
        entityType: "IngestionJob",
        entityId: "job1",
        userEmail: "ops@org.com",
        role: "dispatcher",
        summary: "status: — → Pending",
        route: "POST /api/jobs/retry",
        createdAt: "2026-08-12T11:59:00.000Z",
      }],
    });
  });

  it("returns a truthful overflow flag without exposing the extra row", async () => {
    findMany.mockResolvedValue(Array.from({ length: 101 }, (_, index) => ({
      id: `a${index}`,
      action: "load.update",
      entityType: "Load",
      entityId: `load${index}`,
      userEmail: null,
      role: null,
      changes: null,
      route: null,
      createdAt: new Date("2026-08-12T11:59:00.000Z"),
    })));
    const body = await (await GET(req())).json();
    expect(body.hasMore).toBe(true);
    expect(body.activity).toHaveLength(100);
    expect(body.nextCursor).toEqual(expect.any(String));

    findMany.mockResolvedValue([]);
    const next = await GET(req(`?cursor=${encodeURIComponent(body.nextCursor)}`));
    expect(next.status).toBe(200);
    const where = (findMany.mock.calls[1][0] as { where: Record<string, unknown> }).where;
    expect(where).toMatchObject({
      orgId: "org1",
      AND: [{
        OR: [
          { createdAt: { lt: new Date("2026-08-12T11:59:00.000Z") } },
          {
            createdAt: new Date("2026-08-12T11:59:00.000Z"),
            id: { lt: "a99" },
          },
        ],
      }],
    });
  });

  it("rejects malformed cursors before querying tenant data", async () => {
    const res = await GET(req("?cursor=this-is-not-a-cursor"));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Invalid activity cursor" });
    expect(withOrg).not.toHaveBeenCalled();
  });

  it("redacts sensitive fields and free-text reasons in the org-wide summary", async () => {
    findMany.mockResolvedValue([{
      id: "a1",
      action: "load.update",
      entityType: "Load",
      entityId: "load1",
      userEmail: "ops@org.com",
      role: "dispatcher",
      changes: JSON.stringify({
        reason: "Customer called from private@example.com with token abc123",
        before: { status: "Pending", brokerEmail: "old@example.com", vin: "SECRET-VIN", value: "raw-old-secret" },
        after: { status: "Delivered", brokerEmail: "new@example.com", vin: "NEW-SECRET", value: "raw-new-secret" },
      }),
      route: "PATCH /api/loads",
      createdAt: new Date("2026-08-12T11:59:00.000Z"),
    }]);
    const body = await (await GET(req())).json();
    expect(body.activity[0].summary).toBe("status: Pending → Delivered, value: updated → updated · Reason recorded");
    expect(JSON.stringify(body)).not.toContain("private@example.com");
    expect(JSON.stringify(body)).not.toContain("SECRET-VIN");
    expect(JSON.stringify(body)).not.toContain("brokerEmail");
    expect(JSON.stringify(body)).not.toContain("raw-new-secret");
  });
});
