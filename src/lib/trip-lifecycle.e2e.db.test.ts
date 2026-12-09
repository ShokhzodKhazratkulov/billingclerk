import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";

vi.mock("server-only", () => ({}));

import { PHOTO_ANGLES } from "@/lib/inspection-shared";
import { tripInspectionExecutionScope } from "@/lib/inspection-execution-scope";
import { buildDriverDayTrip } from "@/lib/trips/builder";
import { amendTrip } from "@/lib/trips/amend";
import { cancelTrip } from "@/lib/trips/cancel";
import { completeTrip } from "@/lib/trips/complete";
import { executeTripCommand } from "@/lib/trips/execute";
import { markTripReady } from "@/lib/trips/ready";
import { releaseTrip } from "@/lib/trips/release";
import { previewTripScenario } from "@/lib/trips/scenario-server";

const databaseUrl = process.env.TEST_DATABASE_URL;
const run = `trip_lifecycle_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
const orgId = `${run}_org`;
const driverId = `${run}_driver`;
const truckId = `${run}_truck`;
const trailerId = `${run}_trailer`;
const actor = {
  orgId,
  userId: `${run}_user`,
  email: "dispatcher@example.com",
  role: "dispatcher" as const,
  driverId: null,
};

describe.skipIf(!databaseUrl)("Trip lifecycle against isolated PostgreSQL", () => {
  let pool: pg.Pool;
  let prisma: PrismaClient;
  const orderId = `${run}_shared_order`;
  const loadId = `${run}_load`;
  const siblingLoadId = `${run}_sibling`;
  const vehicleId = `${run}_vehicle`;

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: databaseUrl, max: 4 });
    prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${orgId}, true)`;
      await tx.organization.create({ data: { id: orgId, name: orgId } });
      await tx.truck.create({ data: { id: truckId, orgId, unitNumber: `${run}-T` } });
      await tx.trailer.create({
        data: {
          id: trailerId,
          orgId,
          unitNumber: `${run}-R`,
          trailerType: "CarHauler",
          nominalVehicleCapacity: 7,
        },
      });
      await tx.driver.create({
        data: {
          id: driverId,
          orgId,
          name: "Lifecycle Driver",
          truckId,
          trailerId,
        },
      });
      await tx.order.create({
        data: {
          id: orderId,
          orgId,
          customerName: "Shared Broker",
          origin: "Detroit, MI",
          destination: "Chicago, IL",
        },
      });
      await tx.load.createMany({
        data: [
          {
            id: loadId,
            orgId,
            orderId,
            loadNumber: `${run}-L1`,
            customerName: "Shared Broker",
            origin: "Detroit, MI",
            destination: "Chicago, IL",
            pickupDate: new Date("2026-08-24T00:00:00.000Z"),
          },
          {
            id: siblingLoadId,
            orgId,
            orderId,
            splitSequence: 2,
            loadNumber: `${run}-L2`,
            customerName: "Shared Broker",
            origin: "Detroit, MI",
            destination: "Toledo, OH",
            pickupDate: new Date("2026-08-25T00:00:00.000Z"),
            status: "Delivered",
          },
        ],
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
      const inspectionId = `${run}_inspection`;
      await tx.loadInspection.create({
        data: {
          id: inspectionId,
          orgId,
          loadId,
          orderId,
          vehicleId,
          status: "Completed",
          pickupSignedAt: new Date("2026-08-24T12:00:00.000Z"),
          deliverySignedAt: new Date("2026-08-24T20:00:00.000Z"),
        },
      });
      await tx.inspectionPhoto.createMany({
        data: (["Pickup", "Delivery"] as const).flatMap((phase) =>
          PHOTO_ANGLES.map((angle) => ({
            id: `${run}_${phase}_${angle}`,
            orgId,
            inspectionId,
            phase,
            angle,
            fileKey: `documents/inspections/${orgId}/${phase}/${angle}.jpg`,
          }))
        ),
      });
    }, { timeout: 30_000 });
  });

  afterAll(async () => {
    if (!prisma) return;
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${orgId}, true)`;
      await tx.organization.delete({ where: { id: orgId } });
      await tx.appConfig.deleteMany({ where: { key: `trip_seq:${orgId}` } });
    }).catch(() => {});
    await prisma.$disconnect();
    await pool.end();
  });

  async function inOrg<T>(callback: (tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0]) => Promise<T>) {
    return prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${orgId}, true)`;
      return callback(tx);
    }, { timeout: 30_000 });
  }

  async function reviewedFingerprint(pickupDate: string, loadIds: string[]) {
    return inOrg(async (tx) => (await previewTripScenario(tx, orgId, {
      driverId,
      pickupDate,
      loadIds,
      truckId,
      trailerId,
      candidates: [],
    }, { userId: actor.userId })).bookedCommitFingerprint);
  }

  it("releases a shared-Order load once, derives AllDelivered, and completes office closeout", async () => {
    const bookedCommitFingerprint = await reviewedFingerprint("2026-08-24", [loadId]);
    const built = await inOrg((tx) => buildDriverDayTrip(tx, actor, {
      requestId: `${run}_build`,
      bookedCommitFingerprint,
      driverId,
      pickupDate: "2026-08-24",
      loadIds: [loadId],
      candidateSelections: [],
      truckId,
      trailerId,
    }));
    expect(built).toMatchObject({ ok: true, receipt: { version: 0, effect: "created" } });
    if (!built.ok) throw new Error("Trip build failed");
    const tripId = built.receipt.tripId;

    const ready = await inOrg((tx) => markTripReady(tx, actor, tripId, {
      requestId: `${run}_ready`,
      expectedVersion: 0,
    }));
    expect(ready).toMatchObject({ ok: true, receipt: { version: 1, status: "Ready" } });

    const releaseInput = { requestId: `${run}_release`, expectedVersion: 1 };
    const released = await inOrg((tx) => releaseTrip(tx, actor, tripId, releaseInput));
    expect(released).toMatchObject({
      write: { ok: true, receipt: { version: 2, status: "Released" } },
      notification: { tripId, driverId, kind: "released", loadCount: 1 },
    });
    expect(await inOrg((tx) => tx.load.findFirstOrThrow({
      where: { id: loadId, orgId },
      select: { driverId: true, truckId: true, trailerId: true },
    }))).toEqual({ driverId, truckId, trailerId });
    const replay = await inOrg((tx) => releaseTrip(tx, actor, tripId, releaseInput));
    expect(replay).toMatchObject({ write: released.write, notification: null });

    const acknowledged = await inOrg((tx) => executeTripCommand(tx, actor, tripId, {
      requestId: `${run}_ack`, expectedVersion: 2, command: "acknowledge",
    }));
    expect(acknowledged).toMatchObject({ ok: true, receipt: { version: 3, effect: "acknowledged" } });
    const started = await inOrg((tx) => executeTripCommand(tx, actor, tripId, {
      requestId: `${run}_start`, expectedVersion: 3, command: "start",
    }));
    expect(started).toMatchObject({ ok: true, receipt: { version: 4, status: "InProgress" } });

    const plan = await inOrg((tx) => tx.trip.findFirstOrThrow({
      where: { id: tripId, orgId },
      select: {
        stops: { orderBy: { sequence: "asc" }, select: { id: true, purpose: true } },
        movements: { where: { removedAt: null }, select: { id: true, pickupStopId: true, deliveryStopId: true } },
      },
    }));
    const movement = plan.movements[0];
    if (!movement) throw new Error("Built Trip has no movement");
    await inOrg((tx) => tx.loadInspection.updateMany({
      where: { orgId, loadId },
      data: {
        pickupExecutionScope: tripInspectionExecutionScope({
          driverId,
          loadId,
          vehicleId,
          tripId,
          stopId: movement.pickupStopId,
          movementId: movement.id,
        }),
        deliveryExecutionScope: tripInspectionExecutionScope({
          driverId,
          loadId,
          vehicleId,
          tripId,
          stopId: movement.deliveryStopId,
          movementId: movement.id,
        }),
      },
    }));

    const actions = [
      { command: "arrive_stop" as const, stopId: movement.pickupStopId },
      { command: "pickup_movement" as const, movementId: movement.id },
      { command: "depart_stop" as const, stopId: movement.pickupStopId },
      { command: "arrive_stop" as const, stopId: movement.deliveryStopId },
      { command: "deliver_movement" as const, movementId: movement.id },
    ];
    let version = 4;
    let finalAction;
    for (const [index, action] of actions.entries()) {
      finalAction = await inOrg((tx) => executeTripCommand(tx, actor, tripId, {
        requestId: `${run}_execute_${index}`,
        expectedVersion: version,
        ...action,
      }));
      expect(finalAction.ok).toBe(true);
      version += 1;
    }
    expect(finalAction).toMatchObject({
      ok: true,
      receipt: { version: 9, status: "AllDelivered", effect: "all_delivered" },
    });

    const deliveredCancel = await inOrg((tx) => cancelTrip(tx, actor, tripId, {
      requestId: `${run}_cancel_all_delivered`,
      expectedVersion: 9,
      reason: "Attempt to roll delivered freight back to Direct dispatch",
    }));
    expect(deliveredCancel).toMatchObject({
      write: {
        ok: false,
        code: "trip_not_amendable",
        message: "A delivered Trip cannot be cancelled. Complete its office closeout instead.",
      },
      notification: null,
    });

    const completed = await inOrg((tx) => completeTrip(tx, actor, tripId, {
      requestId: `${run}_complete`,
      expectedVersion: 9,
      actualMiles: 286,
      overrideReason: "Pilot lifecycle test confirms the complete Trip custody chain.",
    }));
    expect(completed).toMatchObject({ ok: true, receipt: { version: 10, status: "Completed" } });

    const final = await inOrg(async (tx) => ({
      trip: await tx.trip.findFirstOrThrow({ where: { id: tripId, orgId } }),
      load: await tx.load.findFirstOrThrow({ where: { id: loadId, orgId } }),
      releaseCommands: await tx.tripCommand.count({ where: { orgId, tripId, command: "release" } }),
      releaseSnapshot: await tx.tripCommand.findFirst({ where: { orgId, tripId, command: "release" }, select: { result: true } }),
    }));
    expect(final.trip).toMatchObject({
      status: "Completed",
      version: 10,
      actualMiles: 286,
      releasedAt: expect.any(Date),
      driverAcknowledgedAt: expect.any(Date),
      allDeliveredAt: expect.any(Date),
      completedAt: expect.any(Date),
    });
    expect(final.load).toMatchObject({ status: "Delivered", driverId, truckId, trailerId });
    expect(final.releaseCommands).toBe(1);
    expect(final.releaseSnapshot?.result).toMatchObject({
      releaseSnapshot: { version: 2, loads: [{ loadId }] },
    });
  });

  it("refuses release if payroll evidence appears after Ready", async () => {
    const newOrderId = `${run}_settled_order`;
    const newLoadId = `${run}_settled_load`;
    const newVehicleId = `${run}_settled_vehicle`;
    await inOrg(async (tx) => {
      await tx.order.create({ data: { id: newOrderId, orgId, customerName: "Payroll Broker", origin: "A", destination: "B" } });
      await tx.load.create({
        data: {
          id: newLoadId, orgId, orderId: newOrderId, loadNumber: `${run}-L3`,
          customerName: "Payroll Broker", origin: "A", destination: "B",
          pickupDate: new Date("2026-08-26T00:00:00.000Z"), driverId,
          driverAssigned: "Lifecycle Driver", truckId, trailerId,
        },
      });
      await tx.vehicle.create({
        data: { id: newVehicleId, orgId, orderId: newOrderId, assignedLoadId: newLoadId, position: 1, source: "manual" },
      });
    });
    const bookedCommitFingerprint = await reviewedFingerprint("2026-08-26", [newLoadId]);
    const built = await inOrg((tx) => buildDriverDayTrip(tx, actor, {
      requestId: `${run}_settled_build`, driverId, pickupDate: "2026-08-26",
      bookedCommitFingerprint, loadIds: [newLoadId], candidateSelections: [], truckId, trailerId,
    }));
    if (!built.ok) throw new Error("Settled refusal Trip build failed");
    const tripId = built.receipt.tripId;
    const extraStopId = `${run}_settled_yard_stop`;
    await inOrg(async (tx) => {
      const aggregate = await tx.tripStop.aggregate({
        where: { orgId, tripId },
        _max: { sequence: true },
      });
      await tx.tripStop.create({
        data: {
          id: extraStopId,
          orgId,
          tripId,
          sequence: (aggregate._max.sequence ?? 0) + 1,
          name: "Return yard",
          purpose: "Yard",
        },
      });
    });
    expect(await inOrg((tx) => markTripReady(tx, actor, tripId, {
      requestId: `${run}_settled_ready`, expectedVersion: 0,
    }))).toMatchObject({ ok: true });

    const settlementId = `${run}_settlement`;
    await inOrg(async (tx) => {
      await tx.settlement.create({
        data: {
          id: settlementId, orgId, driverId,
          periodStart: new Date("2026-08-24T00:00:00.000Z"),
          periodEnd: new Date("2026-08-30T23:59:59.000Z"), status: "Draft",
        },
      });
      await tx.settlementLine.create({
        data: { orgId, settlementId, kind: "load", loadId: newLoadId, label: "Existing pay", amountCents: 10_000 },
      });
    });
    const refused = await inOrg((tx) => releaseTrip(tx, actor, tripId, {
      requestId: `${run}_settled_release`, expectedVersion: 1,
    }));
    expect(refused.write).toMatchObject({ ok: false, code: "trip_not_ready" });
    await inOrg((tx) => tx.settlement.delete({ where: { id: settlementId } }));
    expect(await inOrg((tx) => releaseTrip(tx, actor, tripId, {
      requestId: `${run}_release_after_payroll`, expectedVersion: 1,
    }))).toMatchObject({ write: { ok: true, receipt: { status: "Released", version: 2 } } });
    expect(await inOrg((tx) => amendTrip(tx, actor, tripId, {
      requestId: `${run}_cancel_yard_stop`,
      expectedVersion: 2,
      action: "cancel_stop",
      stopId: extraStopId,
      reason: "Driver will return directly after delivery.",
    }))).toMatchObject({
      write: { ok: true, receipt: { status: "Released", version: 3, effect: "amended" } },
      notification: { kind: "amended", tripId },
    });
    await inOrg(async (tx) => {
      await tx.$queryRaw`SELECT set_config('app.p6_canonical_write', 'on', true)`;
      await tx.load.update({
        where: { id: newLoadId },
        data: { status: "InTransit" },
      });
    });
    expect(await inOrg((tx) => cancelTrip(tx, actor, tripId, {
      requestId: `${run}_released_projection_cancel`,
      expectedVersion: 3,
      reason: "Attempt cancellation after child execution drift",
    }))).toMatchObject({
      write: {
        ok: false,
        code: "trip_projection_blocked",
        details: { loadIds: [newLoadId], movementIds: [] },
      },
      notification: null,
    });
    expect(await inOrg((tx) => tx.tripLoad.count({
      where: { orgId, tripId, loadId: newLoadId, removedAt: null },
    }))).toBe(1);
    await inOrg(async (tx) => {
      await tx.$queryRaw`SELECT set_config('app.p6_canonical_write', 'on', true)`;
      await tx.load.update({
        where: { id: newLoadId },
        data: { status: "Pending" },
      });
    });
    expect(await inOrg((tx) => cancelTrip(tx, actor, tripId, {
      requestId: `${run}_settled_cancel`, expectedVersion: 3, reason: "Return released freight to Direct dispatch",
    }))).toMatchObject({
      write: { ok: true, receipt: { status: "Cancelled", version: 4 } },
      notification: { kind: "cancelled", tripId },
    });
    const cancelled = await inOrg(async (tx) => ({
      activeMemberships: await tx.tripLoad.count({ where: { orgId, tripId, removedAt: null } }),
      load: await tx.load.findFirstOrThrow({ where: { id: newLoadId, orgId }, select: { driverId: true } }),
    }));
    expect(cancelled.activeMemberships).toBe(0);
    expect(cancelled.load.driverId).toBe(driverId);
  });

  it("keeps picked-up freight on its in-progress Trip when cancellation is attempted", async () => {
    const inProgressOrderId = `${run}_in_progress_order`;
    const inProgressLoadId = `${run}_in_progress_load`;
    const inProgressVehicleId = `${run}_in_progress_vehicle`;
    await inOrg(async (tx) => {
      await tx.order.create({
        data: {
          id: inProgressOrderId,
          orgId,
          customerName: "Custody Broker",
          origin: "Flint, MI",
          destination: "Fort Wayne, IN",
        },
      });
      await tx.load.create({
        data: {
          id: inProgressLoadId,
          orgId,
          orderId: inProgressOrderId,
          loadNumber: `${run}-L4`,
          customerName: "Custody Broker",
          origin: "Flint, MI",
          destination: "Fort Wayne, IN",
          pickupDate: new Date("2026-08-27T00:00:00.000Z"),
          driverId,
          driverAssigned: "Lifecycle Driver",
          truckId,
          trailerId,
        },
      });
      await tx.vehicle.create({
        data: {
          id: inProgressVehicleId,
          orgId,
          orderId: inProgressOrderId,
          assignedLoadId: inProgressLoadId,
          position: 1,
          source: "manual",
        },
      });
      const inspectionId = `${run}_in_progress_inspection`;
      await tx.loadInspection.create({
        data: {
          id: inspectionId,
          orgId,
          loadId: inProgressLoadId,
          orderId: inProgressOrderId,
          vehicleId: inProgressVehicleId,
          status: "Completed",
          pickupSignedAt: new Date("2026-08-27T12:00:00.000Z"),
        },
      });
      await tx.inspectionPhoto.createMany({
        data: PHOTO_ANGLES.map((angle) => ({
          id: `${run}_in_progress_Pickup_${angle}`,
          orgId,
          inspectionId,
          phase: "Pickup" as const,
          angle,
          fileKey: `documents/inspections/${orgId}/Pickup/${angle}.jpg`,
        })),
      });
    });

    const bookedCommitFingerprint = await reviewedFingerprint("2026-08-27", [inProgressLoadId]);
    const built = await inOrg((tx) => buildDriverDayTrip(tx, actor, {
      requestId: `${run}_in_progress_build`,
      bookedCommitFingerprint,
      driverId,
      pickupDate: "2026-08-27",
      loadIds: [inProgressLoadId],
      candidateSelections: [],
      truckId,
      trailerId,
    }));
    if (!built.ok) throw new Error("In-progress cancellation Trip build failed");
    const tripId = built.receipt.tripId;
    expect(await inOrg((tx) => markTripReady(tx, actor, tripId, {
      requestId: `${run}_in_progress_ready`, expectedVersion: 0,
    }))).toMatchObject({ ok: true });
    expect(await inOrg((tx) => releaseTrip(tx, actor, tripId, {
      requestId: `${run}_in_progress_release`, expectedVersion: 1,
    }))).toMatchObject({ write: { ok: true, receipt: { version: 2 } } });
    expect(await inOrg((tx) => executeTripCommand(tx, actor, tripId, {
      requestId: `${run}_in_progress_start`, expectedVersion: 2, command: "start",
    }))).toMatchObject({ ok: true, receipt: { version: 3, status: "InProgress" } });

    const movement = await inOrg((tx) => tx.vehicleMovement.findFirstOrThrow({
      where: { orgId, tripId, removedAt: null },
      select: { id: true, pickupStopId: true },
    }));
    await inOrg((tx) => tx.loadInspection.updateMany({
      where: { orgId, loadId: inProgressLoadId },
      data: {
        pickupExecutionScope: tripInspectionExecutionScope({
          driverId,
          loadId: inProgressLoadId,
          vehicleId: inProgressVehicleId,
          tripId,
          stopId: movement.pickupStopId,
          movementId: movement.id,
        }),
      },
    }));
    expect(await inOrg((tx) => executeTripCommand(tx, actor, tripId, {
      requestId: `${run}_in_progress_arrive`,
      expectedVersion: 3,
      command: "arrive_stop",
      stopId: movement.pickupStopId,
    }))).toMatchObject({ ok: true, receipt: { version: 4 } });
    expect(await inOrg((tx) => executeTripCommand(tx, actor, tripId, {
      requestId: `${run}_in_progress_pickup`,
      expectedVersion: 4,
      command: "pickup_movement",
      movementId: movement.id,
    }))).toMatchObject({ ok: true, receipt: { version: 5 } });

    expect(await inOrg((tx) => cancelTrip(tx, actor, tripId, {
      requestId: `${run}_cancel_in_progress`,
      expectedVersion: 5,
      reason: "Attempt to remove freight after pickup",
    }))).toMatchObject({
      write: {
        ok: false,
        code: "trip_not_amendable",
        message: "An in-progress Trip cannot be cancelled. Complete its execution path or use a governed recovery workflow.",
      },
      notification: null,
    });

    const retained = await inOrg(async (tx) => ({
      trip: await tx.trip.findFirstOrThrow({
        where: { id: tripId, orgId },
        select: { status: true, version: true, cancelledAt: true },
      }),
      load: await tx.load.findFirstOrThrow({
        where: { id: inProgressLoadId, orgId },
        select: { status: true, driverId: true },
      }),
      membership: await tx.tripLoad.findFirstOrThrow({
        where: { orgId, tripId, loadId: inProgressLoadId },
        select: { removedAt: true },
      }),
      movement: await tx.vehicleMovement.findFirstOrThrow({
        where: { id: movement.id, orgId },
        select: { status: true, removedAt: true },
      }),
      cancelCommands: await tx.tripCommand.count({
        where: { orgId, tripId, command: "cancel" },
      }),
    }));
    expect(retained.trip).toEqual({ status: "InProgress", version: 5, cancelledAt: null });
    expect(retained.load).toEqual({ status: "InTransit", driverId });
    expect(retained.membership.removedAt).toBeNull();
    expect(retained.movement).toEqual({ status: "PickedUp", removedAt: null });
    expect(retained.cancelCommands).toBe(0);
  });
});
