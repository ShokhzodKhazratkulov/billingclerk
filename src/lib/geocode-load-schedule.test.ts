import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * backfillLoadGeocode unit tests — the db-touching half (review F8: this is
 * where the erase-on-outage defect lived, and it shipped with zero coverage).
 * withOrg, the lane cache, and the geocoder are all mocked; the assertions
 * pin the WRITE DISCIPLINE: failed endpoints omit their columns, refused
 * endpoints write authoritative nulls, and the updateMany where-clause pins
 * all four address fields so a stale job can never beat a concurrent edit.
 */

interface WriteArgs {
  where: Record<string, unknown>;
  data: Record<string, unknown>;
}
type Outcome = { status: string; lat?: number; lng?: number };

const updateMany = vi.fn<(args: WriteArgs) => Promise<{ count: number }>>(
  async () => ({ count: 1 })
);
const findFirst = vi.fn(async (): Promise<Record<string, unknown> | null> => null);
const laneFindUnique = vi.fn(
  async (): Promise<Record<string, number> | null> => null
);
const geocodeLoadEndpoints = vi.fn<
  (origin: unknown, dest: unknown) => Promise<{ origin: Outcome; dest: Outcome }>
>(async () => ({
  origin: { status: "refused" },
  dest: { status: "refused" },
}));

/** First updateMany call's args, asserted present. */
const writtenArgs = (): WriteArgs => {
  const call = updateMany.mock.calls[0]?.[0];
  if (!call) throw new Error("updateMany was not called");
  return call;
};

vi.mock("next/server", () => ({ after: (fn: () => unknown) => void fn() }));
vi.mock("@/lib/db", () => ({ default: { laneDistance: { findUnique: () => laneFindUnique() } } }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));
vi.mock("@/lib/mileage/resolve", () => ({ backfillLoadMiles: vi.fn(async () => null) }));
vi.mock("@/lib/geocode-load", () => ({
  geocodeLoadEndpoints: (o: unknown, d: unknown) => geocodeLoadEndpoints(o, d),
}));
vi.mock("@/lib/with-org", () => ({
  withOrg: async (_orgId: string, fn: (tx: unknown) => unknown) =>
    fn({ load: { findFirst, updateMany } }),
}));

import { backfillLoadGeocode } from "./geocode-load-schedule";

const ROW = {
  origin: "Chicago, IL",
  destination: "Detroit, MI",
  originAddress: "1 Dock St",
  destinationAddress: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  findFirst.mockResolvedValue(ROW);
  laneFindUnique.mockResolvedValue(null);
});

describe("backfillLoadGeocode write discipline", () => {
  it("writes both points when both endpoints resolve", async () => {
    geocodeLoadEndpoints.mockResolvedValue({
      origin: { status: "resolved", lat: 41.88, lng: -87.62 },
      dest: { status: "resolved", lat: 42.33, lng: -83.05 },
    });
    await backfillLoadGeocode("org_1", "load_1");
    expect(updateMany).toHaveBeenCalledTimes(1);
    expect(writtenArgs().data).toEqual({
      originLat: 41.88, originLng: -87.62, destLat: 42.33, destLng: -83.05,
    });
  });

  it("OMITS a failed endpoint's columns — an outage never erases stored coordinates", async () => {
    geocodeLoadEndpoints.mockResolvedValue({
      origin: { status: "resolved", lat: 41.88, lng: -87.62 },
      dest: { status: "failed" },
    });
    await backfillLoadGeocode("org_1", "load_1");
    const data = writtenArgs().data;
    expect(data).toEqual({ originLat: 41.88, originLng: -87.62 });
    expect("destLat" in data).toBe(false);
    expect("destLng" in data).toBe(false);
  });

  it("writes authoritative nulls for a refused endpoint (clears a stale pin)", async () => {
    geocodeLoadEndpoints.mockResolvedValue({
      origin: { status: "refused" },
      dest: { status: "resolved", lat: 42.33, lng: -83.05 },
    });
    await backfillLoadGeocode("org_1", "load_1");
    expect(writtenArgs().data).toEqual({
      originLat: null, originLng: null, destLat: 42.33, destLng: -83.05,
    });
  });

  it("skips the write entirely when both endpoints failed transport", async () => {
    geocodeLoadEndpoints.mockResolvedValue({
      origin: { status: "failed" },
      dest: { status: "failed" },
    });
    await backfillLoadGeocode("org_1", "load_1");
    expect(updateMany).not.toHaveBeenCalled();
  });

  it("pins all four address fields in the where-clause (stale-job race guard)", async () => {
    geocodeLoadEndpoints.mockResolvedValue({
      origin: { status: "refused" },
      dest: { status: "refused" },
    });
    await backfillLoadGeocode("org_1", "load_1");
    expect(writtenArgs().where).toEqual({
      id: "load_1",
      orgId: "org_1",
      origin: ROW.origin,
      destination: ROW.destination,
      originAddress: ROW.originAddress,
      destinationAddress: ROW.destinationAddress,
    });
  });

  it("uses the LaneDistance pair cache before spending a provider call", async () => {
    laneFindUnique.mockResolvedValue({
      originLat: 41.88, originLng: -87.62, destLat: 42.33, destLng: -83.05,
    });
    await backfillLoadGeocode("org_1", "load_1");
    expect(geocodeLoadEndpoints).not.toHaveBeenCalled();
    expect(writtenArgs().data).toEqual({
      originLat: 41.88, originLng: -87.62, destLat: 42.33, destLng: -83.05,
    });
  });

  it("geocodes from the CITY columns, not the street address (city-first precedence)", async () => {
    geocodeLoadEndpoints.mockResolvedValue({
      origin: { status: "refused" },
      dest: { status: "refused" },
    });
    await backfillLoadGeocode("org_1", "load_1");
    expect(geocodeLoadEndpoints).toHaveBeenCalledWith("Chicago, IL", "Detroit, MI");
  });

  it("falls back to the address only when the city column is empty", async () => {
    findFirst.mockResolvedValue({ ...ROW, origin: "" });
    geocodeLoadEndpoints.mockResolvedValue({
      origin: { status: "refused" },
      dest: { status: "refused" },
    });
    await backfillLoadGeocode("org_1", "load_1");
    expect(geocodeLoadEndpoints).toHaveBeenCalledWith("1 Dock St", "Detroit, MI");
  });

  it("no-ops when the load is gone", async () => {
    findFirst.mockResolvedValue(null);
    await backfillLoadGeocode("org_1", "load_1");
    expect(geocodeLoadEndpoints).not.toHaveBeenCalled();
    expect(updateMany).not.toHaveBeenCalled();
  });
});
