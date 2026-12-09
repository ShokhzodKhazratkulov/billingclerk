import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";

const requireOrgSession = vi.fn();
const getRevenueEvents = vi.fn();

vi.mock("@/lib/require-auth", () => ({
  requireOrgSession: (...args: unknown[]) => requireOrgSession(...args),
}));
vi.mock("@/lib/revenue-summary", () => ({
  getRevenueEvents: (...args: unknown[]) => getRevenueEvents(...args),
}));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));

import { GET } from "./route";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-08-21T12:00:00.000Z"));
  vi.clearAllMocks();
  requireOrgSession.mockResolvedValue({ orgId: "org_1", userId: "user_1" });
  getRevenueEvents.mockResolvedValue({
    events: [],
    directLoadCount: 0,
    tripCount: 0,
    confirmedTripCount: 0,
    incompleteTripCount: 0,
  });
});

afterEach(() => vi.useRealTimers());

describe("GET /api/analytics/revenue", () => {
  it("buckets direct Loads and completed Trips once at their execution grain", async () => {
    getRevenueEvents.mockResolvedValue({
      events: [
        {
          grain: "directLoad",
          sourceId: "load_1",
          earnedAt: new Date("2026-01-10T12:00:00.000Z"),
          grossCents: 100_00,
          driverPayCents: 60_00,
          contributionCents: 40_00,
          loadCount: 1,
        },
        {
          grain: "trip",
          sourceId: "trip_1",
          earnedAt: new Date("2026-01-20T12:00:00.000Z"),
          grossCents: 250_00,
          driverPayCents: 150_00,
          contributionCents: 100_00,
          loadCount: 2,
        },
      ],
      directLoadCount: 1,
      tripCount: 1,
      confirmedTripCount: 1,
      incompleteTripCount: 0,
    });

    const response = await GET();
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.series.find((point: { week: string }) => point.week === "Jan '26")).toEqual({
      week: "Jan '26",
      grossDollars: 350,
      netDollars: 140,
      contributionComplete: true,
      incompleteTripCount: 0,
    });
    expect(body.coverage).toEqual({
      directLoadCount: 1,
      tripCount: 1,
      confirmedTripCount: 1,
      incompleteTripCount: 0,
      contributionComplete: true,
    });

    const [orgId, from, to] = getRevenueEvents.mock.calls[0] as [string, Date, Date];
    expect(orgId).toBe("org_1");
    expect(from.toISOString()).toBe("2025-09-01T00:00:00.000Z");
    expect(to.toISOString()).toBe("2026-08-21T12:00:00.000Z");
  });

  it("keeps gross exact but returns null contribution for a month with unconfirmed Trip pay", async () => {
    getRevenueEvents.mockResolvedValue({
      events: [
        {
          grain: "trip",
          sourceId: "trip_waiting",
          earnedAt: new Date("2026-02-05T12:00:00.000Z"),
          grossCents: 900_00,
          driverPayCents: null,
          contributionCents: null,
          loadCount: 3,
        },
      ],
      directLoadCount: 0,
      tripCount: 1,
      confirmedTripCount: 0,
      incompleteTripCount: 1,
    });

    const body = await (await GET()).json();
    expect(body.series.find((point: { week: string }) => point.week === "Feb '26")).toEqual({
      week: "Feb '26",
      grossDollars: 900,
      netDollars: null,
      contributionComplete: false,
      incompleteTripCount: 1,
    });
    expect(body.coverage.contributionComplete).toBe(false);
  });

  it("forwards an unauthenticated response without reading money", async () => {
    requireOrgSession.mockResolvedValue(
      NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    );

    const response = await GET();
    expect(response.status).toBe(401);
    expect(getRevenueEvents).not.toHaveBeenCalled();
  });
});
