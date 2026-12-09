import { NextRequest, NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const requireMobileContext = vi.fn();
const withOrg = vi.fn();
const captureError = vi.fn();
const checkRateLimit = vi.fn();
const mapboxDirections = vi.fn();

vi.mock("@/lib/mobile/context", () => ({
  requireMobileContext: (...args: unknown[]) => requireMobileContext(...args),
}));
vi.mock("@/lib/with-org", () => ({
  withOrg: (...args: unknown[]) => withOrg(...args),
}));
vi.mock("@/lib/observe", () => ({
  captureError: (...args: unknown[]) => captureError(...args),
}));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: (...args: unknown[]) => checkRateLimit(...args),
  rateLimitedResponse: () =>
    NextResponse.json({ error: "Rate limited" }, { status: 429 }),
}));
vi.mock("@/lib/trips/mapbox-navigation-server", () => ({
  mapboxDirections: (...args: unknown[]) => mapboxDirections(...args),
}));

import { GET } from "./route";

const baseContext = {
  userId: "user-1",
  email: "driver@example.com",
  orgId: "org-1",
  role: "driver",
  driverId: "driver-1",
};

describe("GET /api/mobile/v1/loads/[id]/route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    requireMobileContext.mockResolvedValue(baseContext);
    checkRateLimit.mockResolvedValue({ ok: true });
  });

  it("returns 401 when mobile auth fails", async () => {
    requireMobileContext.mockResolvedValue(
      NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    );

    const req = new NextRequest("http://localhost/api/mobile/v1/loads/load-1/route");
    const res = await GET(req, { params: Promise.resolve({ id: "load-1" }) });
    expect(res.status).toBe(401);
  });

  it("returns 404 when load is not found", async () => {
    withOrg.mockImplementation(async (_orgId, fn) => {
      const tx = {
        load: { findFirst: vi.fn().mockResolvedValue(null) },
      };
      return fn(tx);
    });

    const req = new NextRequest("http://localhost/api/mobile/v1/loads/load-1/route");
    const res = await GET(req, { params: Promise.resolve({ id: "load-1" }) });
    expect(res.status).toBe(404);
  });

  it("returns incomplete when coordinates are missing", async () => {
    withOrg.mockImplementation(async (_orgId, fn) => {
      const tx = {
        load: {
          findFirst: vi.fn().mockResolvedValue({
            id: "load-1",
            origin: "Glen Mills, PA",
            destination: "Carbondale, PA",
            originLat: null,
            originLng: null,
            destLat: null,
            destLng: null,
          }),
        },
      };
      return fn(tx);
    });

    const req = new NextRequest("http://localhost/api/mobile/v1/loads/load-1/route");
    const res = await GET(req, { params: Promise.resolve({ id: "load-1" }) });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.status).toBe("incomplete");
    expect(body.coordinates).toEqual([]);
  });

  it("returns ready with full road coordinates when valid", async () => {
    withOrg.mockImplementation(async (_orgId, fn) => {
      const tx = {
        load: {
          findFirst: vi.fn().mockResolvedValue({
            id: "load-1",
            origin: "Glen Mills, PA",
            destination: "Carbondale, PA",
            originLat: 39.8877,
            originLng: -75.4843,
            destLat: 41.5741,
            destLng: -75.5971,
          }),
        },
      };
      return fn(tx);
    });

    mapboxDirections.mockResolvedValue([
      {
        distanceMeters: 237000,
        durationSeconds: 9280,
        geometry: [
          [-75.4843, 39.8877],
          [-75.4839, 39.8873],
          [-75.5971, 41.5741],
        ],
      },
    ]);

    const req = new NextRequest("http://localhost/api/mobile/v1/loads/load-1/route");
    const res = await GET(req, { params: Promise.resolve({ id: "load-1" }) });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.status).toBe("ready");
    expect(body.loadId).toBe("load-1");
    expect(body.distanceMeters).toBe(237000);
    expect(body.durationSeconds).toBe(9280);
    expect(body.coordinates).toHaveLength(3);
  });
});
