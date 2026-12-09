import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient, type Prisma } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";

vi.mock("server-only", () => ({}));

import { readTripAnalyticsTx } from "@/lib/trips/analytics-read";
import { runRowReport } from "@/lib/report-run";
import {
  readRevenueEvents,
  summarizeRevenueEvents,
} from "@/lib/revenue-summary";

const databaseUrl = process.env.TEST_DATABASE_URL ?? (
  process.env.RUN_LIVE_DB_TESTS === "1" ? process.env.DATABASE_URL : undefined
);
const run = `trip_analytics_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
const orgId = `${run}_org`;
const driverId = `${run}_driver`;
const truckId = `${run}_truck`;
const trailerId = `${run}_trailer`;
const tripId = `${run}_trip`;
const grossByLoad = [30_000, 30_000, 30_000, 30_000, 30_000, 30_000, 30_000, 40_625];

describe.skipIf(!databaseUrl)("Trip analytics over the measured 2026-02-13 run shape", () => {
  let pool: pg.Pool;
  let prisma: PrismaClient;

  const scoped = <T>(fn: (tx: Prisma.TransactionClient) => Promise<T>) =>
    prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${orgId}, true)`;
      return fn(tx);
    }, { timeout: 30_000 });

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: databaseUrl, max: 4 });
    prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
    await prisma.organization.create({ data: { id: orgId, name: orgId } });
    await scoped(async (tx) => {
      await tx.truck.create({ data: { id: truckId, orgId, unitNumber: "T-12" } });
      await tx.trailer.create({
        data: {
          id: trailerId,
          orgId,
          unitNumber: "R-9",
          trailerType: "CarHauler",
          nominalVehicleCapacity: 9,
        },
      });
      await tx.driver.create({
        data: { id: driverId, orgId, name: "Reference Driver", truckId, trailerId },
      });
      await tx.trip.create({
        data: {
          id: tripId,
          orgId,
          tripNumber: "T-2041",
          status: "Completed",
          driverId,
          truckId,
          trailerId,
          plannedStartAt: new Date("2026-02-13T08:00:00.000Z"),
          plannedEndAt: new Date("2026-02-13T18:00:00.000Z"),
          actualStartAt: new Date("2026-02-13T08:00:00.000Z"),
          actualEndAt: new Date("2026-02-13T18:00:00.000Z"),
          allDeliveredAt: new Date("2026-02-13T18:00:00.000Z"),
          completedAt: new Date("2026-02-13T18:15:00.000Z"),
          plannedMiles: 1_009,
          actualMiles: 1_015,
        },
      });

      const stops: Array<{ id: string }> = [];
      for (let index = 0; index < 11; index += 1) {
        const pickup = index < 6;
        const hour = pickup ? 9 + index : 12 + index;
        stops.push(await tx.tripStop.create({
          data: {
            id: `${run}_stop_${index + 1}`,
            orgId,
            tripId,
            sequence: index + 1,
            name: `${pickup ? "Pickup" : "Delivery"} ${index + 1}`,
            purpose: pickup ? "Pickup" : "Delivery",
            status: "Departed",
            appointmentEnd: new Date(Date.UTC(2026, 1, 13, hour, 0)),
            actualArrivalAt: new Date(Date.UTC(2026, 1, 13, hour - 1, 55)),
            actualDepartureAt: new Date(Date.UTC(2026, 1, 13, hour, 25)),
          },
        }));
      }

      for (const [index, grossCents] of grossByLoad.entries()) {
        const orderId = `${run}_order_${index + 1}`;
        const loadId = `${run}_load_${index + 1}`;
        const vehicleId = `${run}_vehicle_${index + 1}`;
        const tripLoadId = `${run}_membership_${index + 1}`;
        await tx.order.create({
          data: {
            id: orderId,
            orgId,
            customerName: `Broker ${index % 3}`,
            origin: `Origin ${index % 6}`,
            destination: `Destination ${index % 5}`,
            allocationStatus: "Confirmed",
          },
        });
        await tx.orderFinancials.create({
          data: {
            id: `${run}_order_financials_${index + 1}`,
            orgId,
            orderId,
            grossRate: grossCents,
          },
        });
        await tx.load.create({
          data: {
            id: loadId,
            orgId,
            orderId,
            loadNumber: `REF-${index + 1}`,
            customerName: `Broker ${index % 3}`,
            origin: `Origin ${index % 6}`,
            destination: `Destination ${index % 5}`,
            status: "Delivered",
            pickupDate: new Date("2026-02-13T00:00:00.000Z"),
            deliveryDate: new Date("2026-02-13T00:00:00.000Z"),
            driverId,
            truckId,
            trailerId,
          },
        });
        await tx.loadCompensation.create({
          data: {
            id: `${run}_load_comp_${index + 1}`,
            orgId,
            orderId,
            loadId,
            allocatedGrossCents: grossCents,
            driverPayCents: 0,
            netProfitCents: grossCents,
            allocationStatus: "Confirmed",
          },
        });
        await tx.vehicle.create({
          data: {
            id: vehicleId,
            orgId,
            orderId,
            assignedLoadId: loadId,
            position: 1,
            source: "manual",
          },
        });
        await tx.tripLoad.create({
          data: { id: tripLoadId, orgId, tripId, loadId, addedByUserId: `${run}_user` },
        });
        await tx.vehicleMovement.create({
          data: {
            id: `${run}_movement_${index + 1}`,
            orgId,
            tripId,
            tripLoadId,
            loadId,
            vehicleId,
            pickupStopId: stops[index % 6].id,
            deliveryStopId: stops[6 + (index % 5)].id,
            status: "Delivered",
            pickedUpAt: new Date("2026-02-13T10:00:00.000Z"),
            deliveredAt: new Date("2026-02-13T18:00:00.000Z"),
          },
        });
      }

      const compensation = await tx.tripCompensation.create({
        data: {
          id: `${run}_trip_comp`,
          orgId,
          tripId,
          status: "Confirmed",
          grossBasisCents: 250_625,
          vehicleCount: 8,
          mileageBasisMiles: null,
          stopCount: 11,
          driverPayCents: 175_438,
          contributionCents: 75_187,
          calculationSnapshot: { version: 1 },
          confirmedAt: new Date("2026-02-13T18:20:00.000Z"),
        },
      });
      for (const [index, grossCents] of grossByLoad.entries()) {
        await tx.tripCompensationLoad.create({
          data: {
            id: `${run}_trip_comp_load_${index + 1}`,
            orgId,
            tripCompensationId: compensation.id,
            loadId: `${run}_load_${index + 1}`,
            allocatedGrossCentsAtConfirm: grossCents,
          },
        });
      }
    });
  }, 30_000);

  afterAll(async () => {
    if (!prisma) return;
    await prisma.organization.delete({ where: { id: orgId } }).catch(() => undefined);
    await prisma.$disconnect();
    await pool.end();
  });

  it("returns non-null Phase 12 metrics and exact equipment money", async () => {
    const result = await scoped((tx) => readTripAnalyticsTx(tx, orgId, {
      plannedFrom: "2026-02-13T00:00:00.000Z",
      plannedTo: "2026-02-13T23:59:59.999Z",
    }));
    expect(result.scope).toMatchObject({
      tripCount: 1,
      completedTripCount: 1,
      confirmedTripCount: 1,
      loadCount: 8,
      vehicleCount: 8,
    });
    expect(result.money).toEqual({
      tripGrossCents: 250_625,
      confirmedTripPayCents: 175_438,
      confirmedContributionCents: 75_187,
      grossPerLoadCents: 31_328,
      grossPerVehicleCents: 31_328,
    });
    expect(result.service).toMatchObject({
      averageDwellMinutes: 30,
      dwellMeasuredStopCount: 11,
      departedStopCount: 11,
      pickup: { rateBps: 10_000, measuredCount: 6 },
      delivery: { rateBps: 10_000, measuredCount: 5 },
    });
    expect(result.workflow).toEqual({ awaitingCloseCount: 0, awaitingSettlementCount: 1 });
    expect(result.equipment.trucks).toEqual([{
      id: truckId,
      label: "T-12",
      tripCount: 1,
      confirmedTripCount: 1,
      grossCents: 250_625,
      driverPayCents: 175_438,
      contributionCents: 75_187,
      contributionMarginBps: 3_000,
    }]);
    expect(result.equipment.trailers[0]).toMatchObject({
      id: trailerId,
      label: "R-9",
      grossCents: 250_625,
      contributionCents: 75_187,
    });
  });

  it("projects every backed Trip field through the tenant-scoped report runner", async () => {
    const report = await runRowReport(orgId, { tripId });
    expect(report.truncated).toBe(false);
    expect(report.rows).toHaveLength(8);
    for (const row of report.rows) {
      expect(row.financials).toMatchObject({
        grossRate: expect.any(Number),
        driverPay: null,
        netProfit: null,
      });
      expect(row.trip).toMatchObject({
        id: tripId,
        number: "T-2041",
        status: "Completed",
        driverName: "Reference Driver",
        truck: "T-12",
        trailer: "R-9",
        plannedMiles: 1_009,
        actualMiles: 1_015,
        stopCount: 11,
        loadCount: 8,
        vehicleCount: 8,
        payCents: 175_438,
        contributionCents: 75_187,
      });
      expect(row.tripEvidence).toMatchObject({
        movementCount: 1,
        deliveredMovementCount: 1,
        completedInspectionCount: 0,
        documentCount: 0,
        openExceptionCount: 0,
        codRequired: false,
        codReportedCents: null,
      });
    }

    const absentTrip = await runRowReport(orgId, { tripId: `${run}_absent_trip` });
    expect(absentTrip.rows).toEqual([]);
  });

  it("counts the completed Trip once in the earned-money ledger", async () => {
    const revenue = await scoped((tx) => readRevenueEvents(
      tx,
      orgId,
      new Date("2026-02-01T00:00:00.000Z"),
      new Date("2026-02-28T23:59:59.999Z")
    ));
    expect(revenue).toMatchObject({
      directLoadCount: 0,
      tripCount: 1,
      confirmedTripCount: 1,
      incompleteTripCount: 0,
    });
    expect(revenue.events).toEqual([{
      grain: "trip",
      sourceId: tripId,
      earnedAt: new Date("2026-02-13T18:15:00.000Z"),
      grossCents: 250_625,
      driverPayCents: 175_438,
      contributionCents: 75_187,
      loadCount: 8,
    }]);
    expect(summarizeRevenueEvents(revenue)).toMatchObject({
      grossCents: 250_625,
      driverPayCents: 175_438,
      netCents: 75_187,
      loadCount: 8,
      contributionComplete: true,
    });
  });
});
