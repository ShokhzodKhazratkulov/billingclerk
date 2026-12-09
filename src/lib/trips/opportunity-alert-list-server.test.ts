import type { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ readSource: vi.fn(), capture: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("./opportunity-source-server", () => ({
  readTripOpportunitySourceTx: mocks.readSource,
}));
vi.mock("@/lib/observe", () => ({ captureError: mocks.capture }));

import {
  listTripOpportunityAlertsTx,
  TRIP_OPPORTUNITY_ALERT_CURRENTNESS_TRIP_LIMIT,
} from "./opportunity-alert-list-server";

const now = new Date("2026-08-23T12:00:00.000Z");
const fingerprint = "a".repeat(64);

function alertRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "alert-1",
    watchId: "watch-1",
    tripId: "trip-1",
    loadId: "load-1",
    status: "New",
    version: 1,
    watchVersion: 2,
    tripVersion: 7,
    sourceFingerprint: fingerprint,
    rank: 1,
    pickupInsertIndex: 1,
    deliveryInsertIndex: 2,
    incrementalDistanceMeters: 10_000,
    incrementalDurationSeconds: 600,
    deadheadReductionMeters: null,
    emptySlotMeterUnitsReduction: null,
    confirmedGrossCents: 80_000,
    incrementalContributionCents: null,
    grossPerIncrementalMileCents: 1_000,
    contributionPerIncrementalMileCents: null,
    expiresAt: new Date(now.getTime() + 60_000),
    viewedAt: null,
    dismissedAt: null,
    acceptedAt: null,
    expiredAt: null,
    createdAt: now,
    updatedAt: now,
    watch: { enabled: true, version: 2 },
    trip: { tripNumber: "T-1", status: "Planning", version: 7 },
    load: {
      loadNumber: "L-1",
      customerName: "Broker",
      origin: "Detroit",
      destination: "Chicago",
      status: "Pending",
    },
    ...overrides,
  };
}

function client(rows: ReturnType<typeof alertRow>[]) {
  return {
    tripOpportunityAlert: { findMany: vi.fn().mockResolvedValue(rows) },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.readSource.mockResolvedValue({ sourceFingerprint: fingerprint });
});

describe("Trip opportunity alert currentness", () => {
  it("lists a bounded active page as current only after full source verification", async () => {
    const tx = client([alertRow()]);
    const result = await listTripOpportunityAlertsTx(
      tx as unknown as Prisma.TransactionClient,
      "org-a",
      { limit: 25 },
      now
    );
    expect(tx.tripOpportunityAlert.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        orgId: "org-a",
        status: { in: ["New", "Viewed"] },
        expiresAt: { gt: now },
      },
      take: 26,
    }));
    expect(mocks.readSource).toHaveBeenCalledWith(
      expect.anything(),
      "org-a",
      "trip-1",
      7
    );
    expect(result.alerts[0]).toMatchObject({ reviewState: "current" });
  });

  it("never presents changed watch or Trip versions as current", async () => {
    const tx = client([
      alertRow({ id: "watch-stale", watch: { enabled: true, version: 3 } }),
      alertRow({ id: "trip-stale", trip: { tripNumber: "T-1", status: "Planning", version: 8 } }),
    ]);
    const result = await listTripOpportunityAlertsTx(
      tx as unknown as Prisma.TransactionClient,
      "org-a",
      { limit: 25 },
      now
    );
    expect(result.alerts.map(({ reviewState }) => reviewState))
      .toEqual(["watch_changed", "trip_changed"]);
    expect(mocks.readSource).not.toHaveBeenCalled();
  });

  it("marks load, appointment, or money source changes as non-actionable", async () => {
    mocks.readSource.mockResolvedValueOnce({ sourceFingerprint: "b".repeat(64) });
    const result = await listTripOpportunityAlertsTx(
      client([alertRow()]) as unknown as Prisma.TransactionClient,
      "org-a",
      { limit: 25 },
      now
    );
    expect(result.alerts[0]).toMatchObject({ reviewState: "source_changed" });
  });

  it("fails closed when the authoritative current source cannot be read", async () => {
    mocks.readSource.mockRejectedValueOnce(new Error("source failed"));
    const result = await listTripOpportunityAlertsTx(
      client([alertRow()]) as unknown as Prisma.TransactionClient,
      "org-a",
      { limit: 25 },
      now
    );
    expect(result.alerts[0]).toMatchObject({ reviewState: "source_unavailable" });
    expect(mocks.capture).toHaveBeenCalledOnce();
  });

  it("bounds global currentness work and defers rather than guessing", async () => {
    const rows = Array.from(
      { length: TRIP_OPPORTUNITY_ALERT_CURRENTNESS_TRIP_LIMIT + 2 },
      (_, index) => alertRow({
        id: `alert-${index}`,
        tripId: `trip-${index}`,
        trip: { tripNumber: `T-${index}`, status: "Planning", version: 7 },
      })
    );
    const result = await listTripOpportunityAlertsTx(
      client(rows) as unknown as Prisma.TransactionClient,
      "org-a",
      { limit: 25 },
      now
    );
    expect(mocks.readSource).toHaveBeenCalledTimes(
      TRIP_OPPORTUNITY_ALERT_CURRENTNESS_TRIP_LIMIT
    );
    expect(result.alerts.slice(0, 5).every(({ reviewState }) => reviewState === "current"))
      .toBe(true);
    expect(result.alerts.slice(5).map(({ reviewState }) => reviewState))
      .toEqual(["verification_deferred", "verification_deferred"]);
  });
});
