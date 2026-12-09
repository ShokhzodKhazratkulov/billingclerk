import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  tx: {} as Record<string, unknown>,
  readSource: vi.fn(),
  settle: vi.fn(),
}));

vi.mock("@/lib/with-org", () => ({
  withOrg: async (_orgId: string, work: (tx: unknown) => Promise<unknown>) =>
    work(mocks.tx),
}));
vi.mock("./settings", () => {
  class TripOperationsDisabledError extends Error {}
  return {
    requireTripWritesEnabledTx: vi.fn(),
    readTripSettingsTx: vi.fn(),
    TripOperationsDisabledError,
  };
});
vi.mock("./opportunity-source-server", () => ({
  readTripOpportunitySourceTx: mocks.readSource,
}));
vi.mock("./opportunity-watch-schedule", () => ({
  advanceTripOpportunityWatch: (now: Date, minutes: number) =>
    new Date(now.getTime() + minutes * 60_000),
  settleTripOpportunityWatchTx: mocks.settle,
}));

import { persistFreshTripOpportunityAlerts } from "./opportunity-watch-runner";
import type { TripOpportunityCandidate } from "./opportunity-contract";

const now = new Date("2026-08-23T12:00:00.000Z");
const fingerprint = "a".repeat(64);
const source = {
  tripId: "trip-1",
  tripVersion: 7,
  sourceFingerprint: fingerprint,
};
const snapshot = {
  watch: {
    orgId: "org-a",
    id: "watch-1",
    tripId: "trip-1",
    version: 2,
    cadenceMinutes: 60,
    maxIncrementalDistanceMeters: 200_000,
    minGrossPerIncrementalMileCents: 200,
    minConfirmedGrossCents: null,
    minDeadheadReductionMeters: null,
    maxAlertsPerRun: 3,
    alertTtlMinutes: 1_440,
  },
  source,
  state: "ready",
};

function fact<T>(value: T) {
  return { value, coverage: { state: "covered" as const, reason: null } };
}

function opportunity(): TripOpportunityCandidate {
  return {
    loadId: "load-1",
    loadNumber: "L-1",
    customerName: "Read only",
    origin: "Origin",
    destination: "Destination",
    pickupDate: "2026-08-24",
    promisedDeliveryDate: "2026-08-25",
    vehicleCount: 1,
    billingHref: "/billing?load=load-1",
    rank: 1,
    pickupInsertIndex: 1,
    deliveryInsertIndex: 2,
    metrics: {
      incrementalDistanceMeters: 100_000,
      incrementalMiles: 62,
      incrementalDurationSeconds: 7_200,
      deadheadReductionMeters: fact(10_000),
      emptySlotMeterUnitsReduction: fact(50_000),
      confirmedGrossCents: fact(80_000),
      incrementalContributionCents: fact(40_000),
      grossPerIncrementalMileCents: fact(1_290),
      contributionPerIncrementalMileCents: fact(645),
    },
    reasons: [],
  };
}

function result(opportunities = [opportunity()]) {
  return { status: "ready", provider: "mapbox", opportunities };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.readSource.mockResolvedValue(source);
  mocks.settle.mockResolvedValue(true);
  mocks.tx = {
    tripOpportunityWatch: {
      findFirst: vi.fn().mockResolvedValue({ id: "watch-1", trip: { version: 7 } }),
    },
    tripOpportunityAlert: {
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
      createMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
  };
});

describe("Trip opportunity alert persistence", () => {
  it("re-reads the source and creates no alert when its fingerprint is stale", async () => {
    mocks.readSource.mockResolvedValueOnce({
      ...source,
      sourceFingerprint: "b".repeat(64),
    });
    const persisted = await persistFreshTripOpportunityAlerts(
      snapshot as never,
      "worker-1",
      result() as never,
      now
    );
    expect(persisted).toEqual({ resultCode: "stale", alertCount: 0 });
    expect((mocks.tx.tripOpportunityAlert as { createMany: ReturnType<typeof vi.fn> }).createMany)
      .not.toHaveBeenCalled();
    expect((mocks.tx.tripOpportunityAlert as { updateMany: ReturnType<typeof vi.fn> }).updateMany)
      .toHaveBeenCalledWith(expect.objectContaining({
        where: expect.objectContaining({
          watchId: "watch-1",
          status: { in: ["New", "Viewed"] },
          OR: expect.arrayContaining([
            { sourceFingerprint: { not: "b".repeat(64) } },
          ]),
        }),
        data: expect.objectContaining({ status: "Expired", expiredAt: now }),
      }));
    expect(mocks.settle).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      resultCode: "stale",
      alertCount: 0,
    }));
  });

  it("expires old Trip-version slots before refusing a post-provider stale result", async () => {
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    mocks.tx = {
      tripOpportunityWatch: {
        findFirst: vi.fn().mockResolvedValue({ id: "watch-1", trip: { version: 8 } }),
      },
      tripOpportunityAlert: {
        updateMany,
        createMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    };
    mocks.readSource.mockResolvedValueOnce({
      ...source,
      tripVersion: 8,
      sourceFingerprint: "b".repeat(64),
    });
    const persisted = await persistFreshTripOpportunityAlerts(
      snapshot as never,
      "worker-1",
      result() as never,
      now
    );
    expect(mocks.readSource).toHaveBeenCalledWith(
      expect.anything(),
      "org-a",
      "trip-1",
      8
    );
    expect(updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        OR: expect.arrayContaining([{ tripVersion: { not: 8 } }]),
      }),
    }));
    expect(persisted).toEqual({ resultCode: "stale", alertCount: 0 });
  });

  it("persists only opaque ids, fingerprints, and typed integer metrics", async () => {
    await persistFreshTripOpportunityAlerts(
      snapshot as never,
      "worker-1",
      result() as never,
      now
    );
    const createMany = (mocks.tx.tripOpportunityAlert as {
      createMany: ReturnType<typeof vi.fn>;
    }).createMany;
    const row = createMany.mock.calls[0][0].data[0] as Record<string, unknown>;
    expect(row).toMatchObject({
      orgId: "org-a",
      watchId: "watch-1",
      tripId: "trip-1",
      loadId: "load-1",
      sourceType: "available_haulspan_loads",
      provider: "mapbox",
      confirmedGrossCents: 80_000,
      grossPerIncrementalMileCents: 1_290,
    });
    expect(row.alertFingerprint).toMatch(/^[a-f0-9]{64}$/);
    expect(Object.keys(row)).not.toEqual(expect.arrayContaining([
      "customerName",
      "origin",
      "destination",
      "address",
      "latitude",
      "longitude",
      "vin",
    ]));
    const alerts = mocks.tx.tripOpportunityAlert as {
      updateMany: ReturnType<typeof vi.fn>;
      createMany: ReturnType<typeof vi.fn>;
    };
    expect(alerts.updateMany.mock.invocationCallOrder[0])
      .toBeLessThan(alerts.createMany.mock.invocationCallOrder[0]);
  });

  it("uses a stable fingerprint and treats duplicate insertion as no new alert", async () => {
    const createMany = vi.fn()
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });
    mocks.tx = {
      tripOpportunityWatch: {
        findFirst: vi.fn().mockResolvedValue({ id: "watch-1", trip: { version: 7 } }),
      },
      tripOpportunityAlert: {
        updateMany: vi.fn().mockResolvedValue({ count: 0 }),
        createMany,
      },
    };
    const first = await persistFreshTripOpportunityAlerts(
      snapshot as never,
      "worker-1",
      result() as never,
      now
    );
    const second = await persistFreshTripOpportunityAlerts(
      snapshot as never,
      "worker-1",
      result() as never,
      now
    );
    expect(first).toEqual({ resultCode: "alerted", alertCount: 1 });
    expect(second).toEqual({ resultCode: "no_match", alertCount: 0 });
    expect(createMany.mock.calls[0][0].data[0].alertFingerprint)
      .toBe(createMany.mock.calls[1][0].data[0].alertFingerprint);
    expect(createMany.mock.calls[0][0].skipDuplicates).toBe(true);
  });
});
