import { describe, expect, it, vi } from "vitest";
import type { Prisma } from "@prisma/client";

vi.mock("server-only", () => ({}));

import {
  claimSettlementSourcesTx,
  collectTripSettlementPayTx,
  directLoadTripExclusion,
  isTripPayEnabledForSettlementTx,
  parseTripSettlementSnapshot,
  releaseSettlementSourcesTx,
  resolveSettlementSourcesTx,
  settlementCoverageLoadIds,
} from "./settlement-trip";

const completedAt = new Date("2026-08-13T18:00:00.000Z");

function tripRow(options: { id?: string; compensated?: boolean } = {}) {
  const id = options.id ?? "trip-1";
  const loads = [
    { loadId: `${id}-load-a`, allocatedGrossCentsAtConfirm: 100_000 },
    { loadId: `${id}-load-b`, allocatedGrossCentsAtConfirm: 80_000 },
  ];
  return {
    id,
    tripNumber: id === "trip-1" ? "T-2041" : "T-2042",
    status: "Completed",
    driverId: "driver-1",
    completedAt,
    settledOnSettlementId: null,
    tripLoads: loads.map(({ loadId }) => ({ loadId })),
    compensations: options.compensated === false ? [] : [{
      id: `${id}-comp`,
      status: "Confirmed",
      grossBasisCents: 180_000,
      driverPayCents: 50_400,
      contributionCents: 129_600,
      calculationSnapshot: { basis: "PercentGross", percentBps: 2800 },
      loads,
    }],
  };
}

describe("Trip settlement source collection", () => {
  it("uses the positive none predicate so a direct load with zero TripLoad rows remains eligible", () => {
    expect(directLoadTripExclusion(true)).toEqual({
      tripLoads: {
        none: {
          removedAt: null,
          trip: { status: { in: ["Released", "InProgress", "AllDelivered", "Completed"] } },
        },
      },
    });
    expect(directLoadTripExclusion(false)).toEqual({});
  });

  it("collects confirmed in-window Trips and surfaces unconfirmed Trips separately", async () => {
    const findMany = vi.fn(async () => [tripRow(), tripRow({ id: "trip-2", compensated: false })]);
    const result = await collectTripSettlementPayTx({
      tx: { trip: { findMany } } as unknown as Prisma.TransactionClient,
      orgId: "org-1",
      driverId: "driver-1",
      periodStart: new Date("2026-08-10T00:00:00.000Z"),
      periodEnd: new Date("2026-08-16T23:59:59.999Z"),
      enabled: true,
    });

    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        status: "Completed",
        completedAt: {
          gte: new Date("2026-08-10T00:00:00.000Z"),
          lte: new Date("2026-08-16T23:59:59.999Z"),
        },
        settledOnSettlementId: null,
      }),
    }));
    expect(result.lines).toHaveLength(1);
    expect(result.lines[0]).toMatchObject({
      kind: "trip",
      tripId: "trip-1",
      loadId: null,
      amountCents: 50_400,
      sourceType: "trip-pay",
      childLoadIds: ["trip-1-load-a", "trip-1-load-b"],
    });
    expect(result.awaitingCompensation).toEqual([{
      tripId: "trip-2",
      tripNumber: "T-2042",
      completedAt: completedAt.toISOString(),
      loadCount: 2,
    }]);
  });

  it("stays fully dark when the server-side rollout flag is off", async () => {
    const findMany = vi.fn();
    await expect(collectTripSettlementPayTx({
      tx: { trip: { findMany } } as unknown as Prisma.TransactionClient,
      orgId: "org-1",
      driverId: "driver-1",
      periodStart: new Date(0),
      periodEnd: new Date(),
      enabled: false,
    })).resolves.toEqual({ lines: [], awaitingCompensation: [] });
    expect(findMany).not.toHaveBeenCalled();
  });

  it("requires both Trips and Trip pay to be enabled in persisted org settings", async () => {
    const tx = {
      orgConfig: {
        findMany: vi.fn(async () => [
          { key: "trips.enabled", value: "true" },
          { key: "trips.driverPayEnabled", value: "true" },
        ]),
      },
    } as unknown as Prisma.TransactionClient;
    await expect(isTripPayEnabledForSettlementTx(tx, "org-1")).resolves.toBe(true);
  });
});

describe("Trip settlement validation and both-grain stamps", () => {
  it("revalidates the frozen compensation and builds the deduction-load union", async () => {
    const row = tripRow();
    const collected = await collectTripSettlementPayTx({
      tx: { trip: { findMany: vi.fn(async () => [row]) } } as unknown as Prisma.TransactionClient,
      orgId: "org-1",
      driverId: "driver-1",
      periodStart: new Date("2026-08-10T00:00:00.000Z"),
      periodEnd: new Date("2026-08-16T23:59:59.999Z"),
      enabled: true,
    });
    const tripLine = collected.lines[0];
    const resolution = await resolveSettlementSourcesTx({
      tx: { trip: { findMany: vi.fn(async () => [row]) } } as unknown as Prisma.TransactionClient,
      orgId: "org-1",
      driverId: "driver-1",
      periodStart: new Date("2026-08-10T00:00:00.000Z"),
      periodEnd: new Date("2026-08-16T23:59:59.999Z"),
      lines: [
        { kind: "load", loadId: "direct-1", tripId: null, amountCents: 10_000, sourceType: "load-pay", sourceSnapshot: null },
        tripLine,
      ],
    });

    expect(resolution).toEqual({
      directLoadIds: ["direct-1"],
      tripIds: ["trip-1"],
      tripChildLoadIds: ["trip-1-load-a", "trip-1-load-b"],
      coverageLoadIds: ["direct-1", "trip-1-load-a", "trip-1-load-b"],
    });
    expect(settlementCoverageLoadIds(["direct-1"], [tripLine])).toEqual(
      resolution.coverageLoadIds
    );
    expect(parseTripSettlementSnapshot(tripLine.sourceSnapshot)).toMatchObject({
      tripCompensationId: "trip-1-comp",
      driverPayCents: 50_400,
    });
  });

  it("rejects a Draft whose frozen calculation provenance changed", async () => {
    const row = tripRow();
    const collected = await collectTripSettlementPayTx({
      tx: { trip: { findMany: vi.fn(async () => [row]) } } as unknown as Prisma.TransactionClient,
      orgId: "org-1",
      driverId: "driver-1",
      periodStart: new Date("2026-08-10T00:00:00.000Z"),
      periodEnd: new Date("2026-08-16T23:59:59.999Z"),
      enabled: true,
    });
    const line = collected.lines[0];
    const snapshot = parseTripSettlementSnapshot(line.sourceSnapshot)!;

    await expect(resolveSettlementSourcesTx({
      tx: { trip: { findMany: vi.fn(async () => [row]) } } as unknown as Prisma.TransactionClient,
      orgId: "org-1",
      driverId: "driver-1",
      periodStart: new Date("2026-08-10T00:00:00.000Z"),
      periodEnd: new Date("2026-08-16T23:59:59.999Z"),
      lines: [{
        ...line,
        sourceSnapshot: {
          ...snapshot,
          calculationSnapshot: { basis: "PercentGross", percentBps: 2900 },
        } as unknown as Prisma.InputJsonValue,
      }],
    })).rejects.toThrow("changed after Draft assembly");
  });

  it("claims Trip, child Loads, then direct Loads and releases both grains on void", async () => {
    const calls: string[] = [];
    const tx = {
      trip: {
        updateMany: vi.fn(async () => {
          calls.push("trip");
          return { count: 1 };
        }),
      },
      load: {
        updateMany: vi.fn(async (args: { where: { id?: { in: string[] } } }) => {
          calls.push(args.where.id?.in?.[0]?.startsWith("child") ? "trip-load" : "load");
          return { count: args.where.id?.in?.length ?? 3 };
        }),
      },
    } as unknown as Prisma.TransactionClient;
    const sources = {
      tripIds: ["trip-1"],
      tripChildLoadIds: ["child-1", "child-2"],
      directLoadIds: ["direct-1"],
      coverageLoadIds: ["child-1", "child-2", "direct-1"],
    };
    await claimSettlementSourcesTx(tx, "org-1", "stmt-1", sources);
    expect(calls).toEqual(["trip", "trip-load", "load"]);

    vi.mocked(tx.trip.updateMany).mockResolvedValueOnce({ count: 1 });
    vi.mocked(tx.load.updateMany).mockResolvedValueOnce({ count: 3 });
    await expect(releaseSettlementSourcesTx(tx, "org-1", "stmt-1")).resolves.toEqual({
      releasedTripCount: 1,
      releasedLoadCount: 3,
    });
  });

  it("throws on any conditional-claim shortfall so the transaction rolls back", async () => {
    const tx = {
      trip: { updateMany: vi.fn(async () => ({ count: 0 })) },
      load: { updateMany: vi.fn() },
    } as unknown as Prisma.TransactionClient;
    await expect(claimSettlementSourcesTx(tx, "org-1", "stmt-1", {
      tripIds: ["trip-1"],
      tripChildLoadIds: ["child-1"],
      directLoadIds: [],
      coverageLoadIds: ["child-1"],
    })).rejects.toMatchObject({
      name: "SettlementClaimRaceError",
      grain: "trip",
      lostCount: 1,
    });
    expect(tx.load.updateMany).not.toHaveBeenCalled();
  });
});
