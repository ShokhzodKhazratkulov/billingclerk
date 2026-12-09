import "server-only";

import type { Prisma } from "@prisma/client";
import { takeAdvisoryXactLock } from "@/lib/advisory-lock";
import { takeTripLoadCloseoutLocks } from "@/lib/trips/closeout-lock";
import { logAction } from "@/lib/audit";
import { normalizeVin } from "@/lib/p6/vehicle-contract";
import type { MobileContext } from "@/lib/mobile/context";
import {
  VEHICLE_EXCEPTION_CLASSIFICATION,
  type DriverAvailabilityInput,
  type OperationsExceptionCreateInput,
  type OperationsExceptionUpdateInput,
} from "@/lib/mobile/operations-contract";

type Db = Prisma.TransactionClient;

const OFFICE_ROLES = new Set(["owner", "admin", "dispatcher"]);

export type AvailabilityResult =
  | {
      ok: true;
      driver: {
        id: string;
        availabilityStatus: string;
        availabilityNote: string | null;
        availabilityUpdatedAt: Date | null;
      };
    }
  | { ok: false; reason: "forbidden" | "driver_required" | "driver_not_found" };

export async function updateDriverAvailability(
  actor: MobileContext,
  input: DriverAvailabilityInput,
  metadata: { ip?: string; userAgent?: string },
  tx: Db,
  now: Date = new Date()
): Promise<AvailabilityResult> {
  const isOffice = OFFICE_ROLES.has(actor.role);
  const targetDriverId = actor.driverId ?? input.driverId ?? null;
  if (!isOffice && actor.role !== "driver") {
    return { ok: false, reason: "forbidden" };
  }
  if (!targetDriverId) return { ok: false, reason: "driver_required" };
  if (actor.role === "driver" && actor.driverId !== targetDriverId) {
    return { ok: false, reason: "forbidden" };
  }

  const existing = await tx.driver.findFirst({
    where: { id: targetDriverId, orgId: actor.orgId, status: "Active" },
    select: {
      id: true,
      availabilityStatus: true,
      availabilityNote: true,
      availabilityUpdatedAt: true,
    },
  });
  if (!existing) return { ok: false, reason: "driver_not_found" };

  const availabilityNote = input.note?.trim() || null;
  const driver = await tx.driver.update({
    where: { id: existing.id },
    data: {
      availabilityStatus: input.status,
      availabilityNote,
      availabilityUpdatedAt: now,
    },
    select: {
      id: true,
      availabilityStatus: true,
      availabilityNote: true,
      availabilityUpdatedAt: true,
    },
  });
  await logAction(
    actor,
    {
      action: "driver.availability.update",
      entityType: "Driver",
      entityId: driver.id,
      changes: {
        before: {
          status: existing.availabilityStatus,
          note: existing.availabilityNote,
        },
        after: {
          status: driver.availabilityStatus,
          note: driver.availabilityNote,
        },
      },
      route: "PATCH /api/mobile/v1/operations/availability",
      ip: metadata.ip,
      userAgent: metadata.userAgent,
    },
    tx
  );
  return { ok: true, driver };
}

export async function listOperationsExceptions(actor: MobileContext, tx: Db) {
  const permitted =
    OFFICE_ROLES.has(actor.role) ||
    (actor.role === "driver" && actor.driverId !== null);
  if (!permitted) return null;

  return tx.loadException.findMany({
    where: {
      orgId: actor.orgId,
      ...(actor.driverId ? { driverId: actor.driverId } : {}),
    },
    orderBy: [{ status: "asc" }, { reportedAt: "desc" }],
    take: 200,
    select: {
      id: true,
      loadId: true,
      driverId: true,
      category: true,
      severity: true,
      summary: true,
      status: true,
      reportedAt: true,
      acknowledgedAt: true,
      resolvedAt: true,
      vehicleId: true,
      code: true,
      waivedAt: true,
      waiveReason: true,
      load: { select: { loadNumber: true, origin: true, destination: true } },
      driver: { select: { name: true } },
    },
  });
}

export type CreateOperationsExceptionResult =
  | {
      ok: true;
      exceptionId: string;
      replayed: boolean;
    }
  | {
      ok: false;
      reason:
        | "forbidden"
        | "load_not_found"
        | "vehicle_not_on_load"
        | "idempotency_collision";
    };

/**
 * How an exception is classified. A vehicle-scoped report derives its category
 * and severity from its code so a driver cannot file an absent car as a
 * low-severity paperwork note; a load-level report still carries its own.
 */
function classify(input: OperationsExceptionCreateInput): {
  category: string;
  severity: string;
  vehicleId: string | null;
  code: string | null;
} {
  if ("code" in input) {
    const { category, severity } = VEHICLE_EXCEPTION_CLASSIFICATION[input.code];
    return { category, severity, vehicleId: input.vehicleId, code: input.code };
  }
  return {
    category: input.category,
    severity: input.severity,
    vehicleId: null,
    code: null,
  };
}

export async function createOperationsException(
  actor: MobileContext,
  input: OperationsExceptionCreateInput,
  metadata: { ip?: string; userAgent?: string },
  tx: Db,
  now: Date = new Date()
): Promise<CreateOperationsExceptionResult> {
  const isOffice = OFFICE_ROLES.has(actor.role);
  const isDriver = actor.role === "driver" && actor.driverId !== null;
  if (!isOffice && !isDriver) return { ok: false, reason: "forbidden" };

  const classified = classify(input);
  const lockKey = `${actor.orgId}:operations-exception:${input.requestId}`;
  await takeAdvisoryXactLock(tx, lockKey);
  // Closeout takes the same per-load key before validating exceptions and
  // claiming Completed. Whichever transaction wins is observed in full.
  await takeTripLoadCloseoutLocks(tx, actor.orgId, [input.loadId]);
  const load = await tx.load.findFirst({
    where: {
      id: input.loadId,
      orgId: actor.orgId,
      ...(isDriver ? { driverId: actor.driverId } : {}),
    },
    select: { id: true, driverId: true },
  });
  if (!load) return { ok: false, reason: "load_not_found" };

  // A vehicle-scoped exception must name a vehicle that is actually on this
  // load and still active. Without this a caller could point a waiver-eligible
  // report at another load's car, or at one already voided off the manifest.
  let vehicleIdentity: { vin: string | null; label: string | null } | null = null;
  if (classified.vehicleId) {
    const assigned = await tx.vehicle.findFirst({
      where: {
        orgId: actor.orgId,
        id: classified.vehicleId,
        assignedLoadId: load.id,
        voidedAt: null,
      },
      select: { id: true, rawVin: true, normalizedVin: true, vehicleInfo: true },
    });
    if (!assigned) return { ok: false, reason: "vehicle_not_on_load" };
    // Snapshot WHICH CAR, not just which row — see the schema note on
    // LoadException.vehicleVin.
    vehicleIdentity = {
      vin: assigned.normalizedVin ?? normalizeVin(assigned.rawVin),
      label: assigned.vehicleInfo,
    };

    // One open report per vehicle. `requestId` is minted fresh on every attempt,
    // so it cannot dedupe a re-tap after a lost response — and a driver whose
    // report appears to fail will re-tap. Returning the existing row is the
    // honest answer: dispatch has already been told about this car.
    const alreadyReported = await tx.loadException.findFirst({
      where: {
        orgId: actor.orgId,
        loadId: load.id,
        vehicleId: classified.vehicleId,
        code: classified.code,
        // prisma-not-ok: status is NOT NULL, so this drops no rows.
        status: { not: "Resolved" },
      },
      orderBy: { reportedAt: "desc" },
      select: { id: true },
    });
    if (alreadyReported) {
      return { ok: true, exceptionId: alreadyReported.id, replayed: true };
    }
  }

  const replay = await tx.loadException.findFirst({
    where: { orgId: actor.orgId, clientMutationId: input.requestId },
    select: {
      id: true,
      loadId: true,
      category: true,
      severity: true,
      summary: true,
      vehicleId: true,
      code: true,
    },
  });
  if (replay) {
    if (
      replay.loadId !== input.loadId ||
      replay.category !== classified.category ||
      replay.severity !== classified.severity ||
      replay.summary !== input.summary ||
      replay.vehicleId !== classified.vehicleId ||
      replay.code !== classified.code
    ) {
      return { ok: false, reason: "idempotency_collision" };
    }
    return { ok: true, exceptionId: replay.id, replayed: true };
  }

  const exception = await tx.loadException.create({
    data: {
      orgId: actor.orgId,
      loadId: load.id,
      driverId: load.driverId,
      category: classified.category,
      severity: classified.severity,
      summary: input.summary,
      vehicleId: classified.vehicleId,
      code: classified.code,
      vehicleVin: vehicleIdentity?.vin ?? null,
      vehicleLabel: vehicleIdentity?.label ?? null,
      clientMutationId: input.requestId,
      reportedByUserId: actor.userId,
      reportedAt: now,
    },
    select: { id: true },
  });
  if (classified.category === "Delay") {
    await tx.load.update({
      where: { id: load.id },
      data: { delayReason: input.summary, delayedAt: now },
    });
  }

  await logAction(
    actor,
    {
      action: "load.exception.report",
      entityType: "LoadException",
      entityId: exception.id,
      changes: {
        after: {
          loadId: load.id,
          driverId: load.driverId,
          category: classified.category,
          severity: classified.severity,
          summary: input.summary,
          vehicleId: classified.vehicleId,
          code: classified.code,
        },
      },
      route: "POST /api/mobile/v1/operations/exceptions",
      ip: metadata.ip,
      userAgent: metadata.userAgent,
    },
    tx
  );
  return { ok: true, exceptionId: exception.id, replayed: false };
}

export type UpdateOperationsExceptionResult =
  | { ok: true; exceptionId: string; status: string; replayed: boolean }
  | { ok: false; reason: "forbidden" | "not_found" | "not_waivable" };

export async function updateOperationsException(
  actor: MobileContext,
  input: OperationsExceptionUpdateInput,
  metadata: { ip?: string; userAgent?: string },
  tx: Db,
  now: Date = new Date()
): Promise<UpdateOperationsExceptionResult> {
  if (!OFFICE_ROLES.has(actor.role)) {
    return { ok: false, reason: "forbidden" };
  }
  const locked = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT "id"
    FROM "LoadException"
    WHERE "id" = ${input.exceptionId}
      AND "orgId" = ${actor.orgId}
    FOR UPDATE
  `;
  if (locked.length === 0) return { ok: false, reason: "not_found" };

  const existing = await tx.loadException.findFirst({
    where: { id: input.exceptionId, orgId: actor.orgId },
    select: {
      id: true,
      loadId: true,
      category: true,
      status: true,
      vehicleId: true,
      code: true,
      waivedAt: true,
    },
  });
  if (!existing) return { ok: false, reason: "not_found" };

  if (input.action === "restore") {
    // The car turned up. Put the evidence obligation back so the gate blocks
    // again until it is inspected, and clear the authorization rather than
    // leaving a dead one on the row for the next reader to misjudge. Who
    // released it and why stays in the audit log.
    if (!existing.vehicleId || !existing.code) {
      return { ok: false, reason: "not_waivable" };
    }
    if (!existing.waivedAt) {
      return {
        ok: true,
        exceptionId: existing.id,
        status: existing.status,
        replayed: true,
      };
    }
    const restored = await tx.loadException.update({
      where: { id: existing.id },
      data: { waivedAt: null, waivedByUserId: null, waiveReason: null },
      select: { id: true, status: true },
    });
    await logAction(
      actor,
      {
        action: "load.exception.restore",
        entityType: "LoadException",
        entityId: restored.id,
        changes: {
          before: { waivedAt: existing.waivedAt },
          after: {
            loadId: existing.loadId,
            vehicleId: existing.vehicleId,
            waivedAt: null,
            restoreReason: input.reason,
          },
        },
        route: "PATCH /api/mobile/v1/operations/exceptions",
        ip: metadata.ip,
        userAgent: metadata.userAgent,
      },
      tx
    );
    return {
      ok: true,
      exceptionId: restored.id,
      status: restored.status,
      replayed: false,
    };
  }

  if (input.action === "waive") {
    // A waiver releases ONE named vehicle from the evidence gate. There is
    // nothing to release on a load-level exception, and nothing to add to one
    // already waived.
    if (!existing.vehicleId || !existing.code) {
      return { ok: false, reason: "not_waivable" };
    }
    if (existing.waivedAt) {
      return {
        ok: true,
        exceptionId: existing.id,
        status: existing.status,
        replayed: true,
      };
    }
    const waived = await tx.loadException.update({
      where: { id: existing.id },
      data: {
        waivedAt: now,
        waivedByUserId: actor.userId,
        waiveReason: input.reason,
        // Waiving is also the office acknowledging the report, but it never
        // resolves it: the vehicle is still unaccounted for as freight.
        ...(existing.status === "Open"
          ? { status: "Acknowledged", acknowledgedByUserId: actor.userId, acknowledgedAt: now }
          : {}),
      },
      select: { id: true, status: true },
    });
    await logAction(
      actor,
      {
        action: "load.exception.waive",
        entityType: "LoadException",
        entityId: waived.id,
        changes: {
          before: { status: existing.status, waivedAt: null },
          after: {
            status: waived.status,
            loadId: existing.loadId,
            vehicleId: existing.vehicleId,
            code: existing.code,
            waivedAt: now,
            waiveReason: input.reason,
          },
        },
        route: "PATCH /api/mobile/v1/operations/exceptions",
        ip: metadata.ip,
        userAgent: metadata.userAgent,
      },
      tx
    );
    return {
      ok: true,
      exceptionId: waived.id,
      status: waived.status,
      replayed: false,
    };
  }

  const targetStatus =
    input.action === "acknowledge" ? "Acknowledged" : "Resolved";
  if (
    existing.status === targetStatus ||
    (input.action === "acknowledge" && existing.status === "Resolved")
  ) {
    return {
      ok: true,
      exceptionId: existing.id,
      status: existing.status,
      replayed: true,
    };
  }

  const exception = await tx.loadException.update({
    where: { id: existing.id },
    data:
      input.action === "acknowledge"
        ? {
            status: "Acknowledged",
            acknowledgedByUserId: actor.userId,
            acknowledgedAt: now,
          }
        : {
            status: "Resolved",
            resolvedByUserId: actor.userId,
            resolvedAt: now,
          },
    select: { id: true, status: true },
  });

  if (input.action === "resolve" && existing.category === "Delay") {
    const nextDelay = await tx.loadException.findFirst({
      where: {
        orgId: actor.orgId,
        loadId: existing.loadId,
        category: "Delay",
        status: { in: ["Open", "Acknowledged"] },
      },
      orderBy: { reportedAt: "desc" },
      select: { summary: true, reportedAt: true },
    });
    await tx.load.update({
      where: { id: existing.loadId },
      data: {
        delayReason: nextDelay?.summary ?? null,
        delayedAt: nextDelay?.reportedAt ?? null,
      },
    });
  }

  await logAction(
    actor,
    {
      action:
        input.action === "acknowledge"
          ? "load.exception.acknowledge"
          : "load.exception.resolve",
      entityType: "LoadException",
      entityId: exception.id,
      changes: {
        before: { status: existing.status },
        after: { status: exception.status },
      },
      route: "PATCH /api/mobile/v1/operations/exceptions",
      ip: metadata.ip,
      userAgent: metadata.userAgent,
    },
    tx
  );
  return {
    ok: true,
    exceptionId: exception.id,
    status: exception.status,
    replayed: false,
  };
}
