import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  session,
  requireOrgSession,
  inspectionFindFirst,
  inspectionFindMany,
  captureError,
} = vi.hoisted(() => {
  const session = {
    orgId: "org_1",
    role: "readonly",
    email: "viewer@example.com",
    userId: "user_1",
  };
  return {
    session,
    requireOrgSession: vi.fn(async () => session),
    inspectionFindFirst: vi.fn(),
    inspectionFindMany: vi.fn(),
    captureError: vi.fn(),
  };
});

vi.mock("@/lib/require-auth", () => ({ requireOrgSession }));
vi.mock("@/lib/observe", () => ({ captureError }));
vi.mock("@/lib/with-org", () => ({
  withOrg: (orgId: string, fn: (tx: unknown) => unknown) => {
    expect(orgId).toBe("org_1");
    return fn({
      loadInspection: {
        findFirst: inspectionFindFirst,
        findMany: inspectionFindMany,
      },
    });
  },
}));

import { NextRequest, NextResponse } from "next/server";
import { GET } from "./route";

function request(query = "") {
  return new NextRequest(`http://local/api/inspections${query}`);
}

function inspectionRow(id: string, status = "Completed") {
  return {
    id,
    status,
    createdAt: new Date("2026-07-14T12:00:00.000Z"),
    pickupSignedAt: new Date("2026-07-14T12:15:00.000Z"),
    deliverySignedAt: status === "Completed" ? new Date("2026-07-15T12:00:00.000Z") : null,
    load: {
      id: `load_${id}`,
      loadNumber: `L-${id}`,
      origin: "Austin, TX",
      destination: "Denver, CO",
      driver: { id: "drv_1", name: "Alex Driver" },
    },
    photos: [{ phase: "Pickup" }, { phase: "Pickup" }, { phase: "Delivery" }],
    _count: { damages: 2 },
    // A maliciously wide test fixture proves the explicit select/DTO does not
    // accidentally serialize capture credentials or storage pointers.
    tokens: [{ token: "secret-token" }],
    consignorSignatureKey: "documents/inspections/org_1/private.png",
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  requireOrgSession.mockResolvedValue(session);
  inspectionFindFirst.mockResolvedValue({ id: "cursor_1" });
  inspectionFindMany.mockResolvedValue([]);
});

describe("GET /api/inspections", () => {
  it("returns the lean org-wide DTO with phase photo counts and no capture secrets", async () => {
    inspectionFindMany.mockResolvedValue([inspectionRow("1")]);
    const response = await GET(request());
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toEqual({
      rows: [
        {
          id: "1",
          status: "Completed",
          load: {
            id: "load_1",
            loadNumber: "L-1",
            origin: "Austin, TX",
            destination: "Denver, CO",
          },
          driver: { id: "drv_1", name: "Alex Driver" },
          damageCount: 2,
          photoCounts: { Pickup: 2, Delivery: 1, total: 3 },
          createdAt: "2026-07-14T12:00:00.000Z",
          pickupSignedAt: "2026-07-14T12:15:00.000Z",
          deliverySignedAt: "2026-07-15T12:00:00.000Z",
        },
      ],
      nextCursor: null,
    });
    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain("secret-token");
    expect(serialized).not.toContain("SignatureKey");
    expect(serialized).not.toContain("documents/inspections");
  });

  it("excludes Voided by default and scopes every query to the session org", async () => {
    await GET(request());
    const where = inspectionFindMany.mock.calls[0][0].where;
    expect(where).toEqual({ orgId: "org_1", status: { not: "Voided" } });
  });

  it("combines status, driver, and load filters", async () => {
    const response = await GET(
      request("?status=Completed&driverId=drv_9&loadId=load_9&take=25")
    );
    expect(response.status).toBe(200);
    expect(inspectionFindMany.mock.calls[0][0]).toEqual(
      expect.objectContaining({
        where: {
          orgId: "org_1",
          status: "Completed",
          load: { driverId: "drv_9" },
          loadId: "load_9",
        },
        take: 26,
      })
    );
  });

  it("opts into Voided rows explicitly", async () => {
    const response = await GET(request("?status=Voided&includeVoided=1"));
    expect(response.status).toBe(200);
    expect(inspectionFindMany.mock.calls[0][0].where).toEqual({
      orgId: "org_1",
      status: "Voided",
    });
  });

  it("returns a stable next cursor while limiting the response to take", async () => {
    inspectionFindMany.mockResolvedValue([
      inspectionRow("newest"),
      inspectionRow("middle"),
      inspectionRow("oldest"),
    ]);
    const response = await GET(request("?take=2"));
    const body = await response.json();
    expect(body.rows.map((row: { id: string }) => row.id)).toEqual(["newest", "middle"]);
    expect(body.nextCursor).toBe("middle");
    expect(inspectionFindMany.mock.calls[0][0].orderBy).toEqual([
      { createdAt: "desc" },
      { id: "desc" },
    ]);
  });

  it("preflights a next-page cursor under the same org and filters", async () => {
    const response = await GET(request("?cursor=cursor_1&driverId=drv_1&take=10"));
    expect(response.status).toBe(200);
    expect(inspectionFindFirst).toHaveBeenCalledWith({
      where: {
        orgId: "org_1",
        status: { not: "Voided" },
        load: { driverId: "drv_1" },
        id: "cursor_1",
      },
      select: { id: true },
    });
    expect(inspectionFindMany.mock.calls[0][0]).toEqual(
      expect.objectContaining({ cursor: { id: "cursor_1" }, skip: 1 })
    );
  });

  it("rejects a missing or cross-org cursor without running the positioned query", async () => {
    inspectionFindFirst.mockResolvedValue(null);
    const response = await GET(request("?cursor=foreign_cursor"));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "Invalid cursor" });
    expect(inspectionFindMany).not.toHaveBeenCalled();
  });

  it.each([
    "?status=Unknown",
    "?status=Voided",
    "?take=0",
    "?take=101",
    "?take=abc",
    "?includeVoided=yes",
  ])("rejects invalid query %s", async (query) => {
    const response = await GET(request(query));
    expect(response.status).toBe(400);
    expect(inspectionFindMany).not.toHaveBeenCalled();
  });

  it("returns an auth denial without querying", async () => {
    requireOrgSession.mockResolvedValue(
      NextResponse.json({ error: "Unauthorized" }, { status: 401 }) as never
    );
    const response = await GET(request());
    expect(response.status).toBe(401);
    expect(inspectionFindMany).not.toHaveBeenCalled();
  });
});
