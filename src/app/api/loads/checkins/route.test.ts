import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const requireRole = vi.fn();
const withOrg = vi.fn();
const logAction = vi.fn();
const captureError = vi.fn();
const findMany = vi.fn();

vi.mock("server-only", () => ({}));
vi.mock("@/lib/require-role", () => ({ requireRole: (...args: unknown[]) => requireRole(...args) }));
vi.mock("@/lib/with-org", () => ({ withOrg: (...args: unknown[]) => withOrg(...args) }));
vi.mock("@/lib/audit", () => ({ logAction: (...args: unknown[]) => logAction(...args) }));
vi.mock("@/lib/observe", () => ({ captureError: (...args: unknown[]) => captureError(...args) }));

import { GET, POST } from "./route";

const actor = { orgId: "org-1", role: "dispatcher", userId: "user-1", email: "dispatch@example.com" };

function request(body: unknown) {
  return new NextRequest("http://localhost/api/loads/checkins", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

function fakeTx(load: { id: string; driverId: string | null } | null, recent: unknown = null) {
  return {
    $queryRaw: vi.fn(async () => load ? [{ id: load.id }] : []),
    load: { findFirst: vi.fn(async () => load) },
    loadCheckin: {
      findFirst: vi.fn(async () => recent),
      create: vi.fn(async ({ data }: { data: unknown }) => ({ id: "checkin-1", ...(data as object) })),
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  requireRole.mockResolvedValue(actor);
  logAction.mockResolvedValue(undefined);
  findMany.mockResolvedValue([]);
  withOrg.mockImplementation((_org, fn) => fn({ loadCheckin: { findMany } }));
});

describe("GET /api/loads/checkins", () => {
  it("returns phone-source rows with nullable coordinates and notes", async () => {
    findMany.mockResolvedValueOnce([{
      id: "checkin-1", lat: null, lng: null, accuracy: null, source: "phone",
      note: "Driver called from I-95", createdAt: new Date("2026-07-15T12:00:00Z"),
      driver: { name: "Alex" },
    }]);
    const response = await GET(new NextRequest("http://localhost/api/loads/checkins?loadId=load-1"));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ checkins: [expect.objectContaining({
      id: "checkin-1", lat: null, lng: null, source: "phone", note: "Driver called from I-95",
    })] });
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { orgId: "org-1", loadId: "load-1" }, take: 30,
    }));
  });

  it("requires a load id", async () => {
    const response = await GET(new NextRequest("http://localhost/api/loads/checkins"));
    expect(response.status).toBe(400);
    expect(findMany).not.toHaveBeenCalled();
  });
});

describe("POST /api/loads/checkins", () => {
  it("enforces the dispatcher/admin role gate", async () => {
    requireRole.mockResolvedValue(NextResponse.json({ error: "Forbidden" }, { status: 403 }));
    expect((await POST(request({ loadId: "load-1" }))).status).toBe(403);
    expect(withOrg).not.toHaveBeenCalled();
  });

  it("records a nullable-coordinate phone event for the assigned driver and audits in-tx", async () => {
    const tx = fakeTx({ id: "load-1", driverId: "driver-1" });
    withOrg.mockImplementation((_org, fn) => fn(tx));
    const response = await POST(request({ loadId: "load-1", note: "Driver called from receiver" }));
    expect(response.status).toBe(200);
    expect(tx.load.findFirst).toHaveBeenCalledWith({
      where: { id: "load-1", orgId: "org-1" }, select: { id: true, driverId: true },
    });
    expect(tx.loadCheckin.create).toHaveBeenCalledWith({ data: {
      orgId: "org-1", loadId: "load-1", driverId: "driver-1", source: "phone",
      lat: null, lng: null, accuracy: null, note: "Driver called from receiver",
    } });
    expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(tx.loadCheckin.findFirst.mock.invocationCallOrder[0]);
    expect(logAction).toHaveBeenCalledWith(actor, expect.objectContaining({ action: "load.checkin.phone" }), tx);
  });

  it("rejects a load without an assigned driver", async () => {
    const tx = fakeTx({ id: "load-1", driverId: null });
    withOrg.mockImplementation((_org, fn) => fn(tx));
    const response = await POST(request({ loadId: "load-1" }));
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toEqual({ error: "Assign a driver before recording a check-in" });
    expect(tx.loadCheckin.create).not.toHaveBeenCalled();
  });

  it("shares the five-minute throttle with an existing GPS event", async () => {
    const tx = fakeTx({ id: "load-1", driverId: "driver-1" }, { id: "gps-checkin" });
    withOrg.mockImplementation((_org, fn) => fn(tx));
    const response = await POST(request({ loadId: "load-1", note: "Called" }));
    expect(response.status).toBe(409);
    expect(tx.loadCheckin.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ orgId: "org-1", loadId: "load-1", createdAt: { gte: expect.any(Date) } }),
    }));
    expect(tx.loadCheckin.create).not.toHaveBeenCalled();
  });
});
