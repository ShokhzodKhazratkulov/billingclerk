import "server-only";

import type { Prisma } from "@prisma/client";
import { takeAdvisoryXactLock } from "@/lib/advisory-lock";
import { logAction } from "@/lib/audit";
import { createLoadCheckin } from "@/lib/load-checkin-server";
import type { MobileContext } from "@/lib/mobile/context";
import type { LocationShareCommand } from "@/lib/mobile/operations-contract";

type Db = Prisma.TransactionClient;

const OFFICE_ROLES = new Set(["owner", "admin", "dispatcher"]);

export async function listLocationShares(actor: MobileContext, tx: Db) {
  const permitted =
    OFFICE_ROLES.has(actor.role) ||
    (actor.role === "driver" && actor.driverId !== null);
  if (!permitted) return null;

  return tx.driverLocationShare.findMany({
    where: {
      orgId: actor.orgId,
      status: "Active",
      ...(actor.driverId ? { driverId: actor.driverId } : {}),
    },
    orderBy: [{ lastCheckinAt: "desc" }, { consentedAt: "desc" }],
    take: 200,
    select: {
      id: true,
      loadId: true,
      driverId: true,
      status: true,
      consentedAt: true,
      lastCheckinAt: true,
      load: {
        select: {
          loadNumber: true,
          origin: true,
          destination: true,
          checkins: {
            orderBy: { createdAt: "desc" },
            take: 1,
            select: {
              lat: true,
              lng: true,
              accuracy: true,
              createdAt: true,
            },
          },
        },
      },
      driver: { select: { name: true } },
    },
  });
}

export type LocationShareResult =
  | {
      ok: true;
      sessionId: string;
      status: "Active" | "Stopped";
      replayed: boolean;
    }
  | {
      ok: false;
      reason:
        | "forbidden"
        | "load_not_found"
        | "inactive_load"
        | "sharing_not_active"
        | "throttled";
    };

export async function applyLocationShareCommand(
  actor: MobileContext,
  command: LocationShareCommand,
  metadata: { ip?: string; userAgent?: string },
  tx: Db,
  now: Date = new Date()
): Promise<LocationShareResult> {
  if (actor.role !== "driver" || !actor.driverId) {
    return { ok: false, reason: "forbidden" };
  }
  const lockKey = `${actor.orgId}:location-share:${actor.driverId}:${command.loadId}`;
  await takeAdvisoryXactLock(tx, lockKey);
  const load = await tx.load.findFirst({
    where: {
      id: command.loadId,
      orgId: actor.orgId,
      driverId: actor.driverId,
    },
    select: { id: true, status: true },
  });
  if (!load) return { ok: false, reason: "load_not_found" };
  if (load.status === "Delivered" || load.status === "Cancelled") {
    return { ok: false, reason: "inactive_load" };
  }

  const active = await tx.driverLocationShare.findFirst({
    where: {
      orgId: actor.orgId,
      loadId: load.id,
      driverId: actor.driverId,
      status: "Active",
    },
    select: { id: true },
  });

  if (command.command === "start") {
    if (active) {
      return {
        ok: true,
        sessionId: active.id,
        status: "Active",
        replayed: true,
      };
    }
    const session = await tx.driverLocationShare.create({
      data: {
        orgId: actor.orgId,
        loadId: load.id,
        driverId: actor.driverId,
        consentUserId: actor.userId,
        status: "Active",
        consentedAt: now,
      },
      select: { id: true },
    });
    await auditLocation(actor, "start", session.id, load.id, metadata, tx);
    return {
      ok: true,
      sessionId: session.id,
      status: "Active",
      replayed: false,
    };
  }

  if (!active) return { ok: false, reason: "sharing_not_active" };

  if (command.command === "stop") {
    await tx.driverLocationShare.update({
      where: { id: active.id },
      data: { status: "Stopped", stoppedAt: now },
    });
    await auditLocation(actor, "stop", active.id, load.id, metadata, tx);
    return {
      ok: true,
      sessionId: active.id,
      status: "Stopped",
      replayed: false,
    };
  }

  const checkin = await createLoadCheckin(tx, {
    orgId: actor.orgId,
    loadId: load.id,
    requiredDriverId: actor.driverId,
    source: "gps",
    lat: command.lat,
    lng: command.lng,
    accuracy: command.accuracy ?? null,
    note: null,
    now,
  });
  if (checkin.kind === "throttled") {
    return { ok: false, reason: "throttled" };
  }
  if (checkin.kind !== "ok") {
    return { ok: false, reason: "load_not_found" };
  }
  await tx.driverLocationShare.update({
    where: { id: active.id },
    data: { lastCheckinAt: now },
  });
  await auditLocation(actor, "checkin", active.id, load.id, metadata, tx);
  return {
    ok: true,
    sessionId: active.id,
    status: "Active",
    replayed: false,
  };
}

async function auditLocation(
  actor: MobileContext,
  action: "start" | "checkin" | "stop",
  sessionId: string,
  loadId: string,
  metadata: { ip?: string; userAgent?: string },
  tx: Db
) {
  await logAction(
    actor,
    {
      action: `driver.location-sharing.${action}`,
      entityType: "DriverLocationShare",
      entityId: sessionId,
      changes: { after: { loadId, action } },
      route: "POST /api/mobile/v1/operations/location",
      ip: metadata.ip,
      userAgent: metadata.userAgent,
    },
    tx
  );
}
