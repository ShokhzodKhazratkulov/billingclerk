import "server-only";
/**
 * THE writer for the /fleet workspace's Truck/Trailer mutations (FLT-9,
 * Wave D): field edits and the retirement tombstone. Every function takes the
 * caller's withOrg `tx` (never opens its own transaction) and an `orgId`,
 * and returns `{ ok: true, unit } | { ok: false, refusal }`; routes map
 * `refusal.status`. POST /api/fleet (inline create) keeps its own writer —
 * this module owns everything that happens to a unit AFTER it exists.
 *
 * `archivedAt` is THE tombstone and this is its first writer: Truck/Trailer
 * carry no 'Archived' status member on purpose (fleet-vocabulary.ts), and
 * the partial unique indexes on (orgId, unitNumber|vin) WHERE archivedAt IS
 * NULL make a retired unit number reusable by design (C-1).
 *
 * RETIREMENT PRECONDITIONS (C-18 — the screen must be able to show the
 * deciding fact, so each refusal carries it): a unit still assigned to an
 * active driver, or referenced by a trip or load that is not terminal, is
 * refused with the names/counts. Archiving would otherwise leave the driver
 * profile pointing at a retired unit and the dispatch selector unable to
 * show what a live trip is running on.
 *
 * C-7: the caught unique violation (unit number / VIN already live) sits
 * under a SAVEPOINT written BEFORE its try — a failed statement aborts the
 * caller's PostgreSQL transaction otherwise.
 */
import type { Prisma, Trailer, Truck } from "@prisma/client";
import { isUniqueViolation } from "@/lib/prisma-errors";
import { ACTIVE_TRIP_STATUSES } from "@/lib/trips/vocabulary";
import type { FleetUnitKind, TrailerPatchInput, TruckPatchInput } from "./validation";

export const FLEET_REFUSAL_STATUS = {
  "not-found": 404,
  "archived": 409,
  "not-archived": 409,
  "unit-number-conflict": 409,
  "drivers-assigned": 409,
  "active-trips": 409,
  "active-loads": 409,
} as const;
export type FleetRefusalCode = keyof typeof FLEET_REFUSAL_STATUS;

export interface FleetRefusal {
  code: FleetRefusalCode;
  status: number;
  detail?: Record<string, unknown>;
}
type Refused = { ok: false; refusal: FleetRefusal };
export type UnitOf<K extends FleetUnitKind> = K extends "truck" ? Truck : Trailer;
/** `before` is the pre-image of exactly the keys the caller changed — what
 *  the audit row records as `changes.before` (audit.ts moneyEditChanges shape). */
export type UnitResult<K extends FleetUnitKind> =
  | { ok: true; unit: UnitOf<K>; before: Record<string, unknown> }
  | Refused;

function preImage(current: object, keys: string[]): Record<string, unknown> {
  const row = current as Record<string, unknown>;
  return Object.fromEntries(keys.map((k) => [k, row[k]]));
}

function refuse(code: FleetRefusalCode, detail?: Record<string, unknown>): Refused {
  return { ok: false, refusal: { code, status: FLEET_REFUSAL_STATUS[code], ...(detail ? { detail } : {}) } };
}

/** Load statuses that still need the unit — mirrors the two non-terminal
 *  members of LOAD_STATUSES (src/lib/validation.ts). Spelled here rather
 *  than imported: validation.ts is a route-layer module (next/server). */
const ACTIVE_LOAD_STATUSES = ["Pending", "InTransit"] as const;

async function findUnit<K extends FleetUnitKind>(
  tx: Prisma.TransactionClient,
  orgId: string,
  kind: K,
  id: string
): Promise<UnitOf<K> | null> {
  const row = kind === "truck"
    ? await tx.truck.findFirst({ where: { id, orgId } })
    : await tx.trailer.findFirst({ where: { id, orgId } });
  return row as UnitOf<K> | null;
}

/** Edit a live unit's fields. An archived unit is frozen (409 archived) —
 *  restore it first; a unit number / VIN already carried by another LIVE
 *  unit is 409 unit-number-conflict (the partial unique index decides). */
export async function updateUnit<K extends FleetUnitKind>(
  tx: Prisma.TransactionClient,
  orgId: string,
  kind: K,
  id: string,
  patch: K extends "truck" ? TruckPatchInput : TrailerPatchInput
): Promise<UnitResult<K>> {
  const current = await findUnit(tx, orgId, kind, id);
  if (!current) return refuse("not-found");
  if (current.archivedAt) return refuse("archived");

  await tx.$executeRaw`SAVEPOINT fleet_unit_update`;
  try {
    const updated = kind === "truck"
      ? await tx.truck.update({ where: { id, orgId }, data: patch as TruckPatchInput })
      : await tx.trailer.update({ where: { id, orgId }, data: patch as TrailerPatchInput });
    await tx.$executeRaw`RELEASE SAVEPOINT fleet_unit_update`;
    return { ok: true, unit: updated as UnitOf<K>, before: preImage(current, Object.keys(patch)) };
  } catch (error) {
    if (isUniqueViolation(error)) {
      await tx.$executeRaw`ROLLBACK TO SAVEPOINT fleet_unit_update`;
      return refuse("unit-number-conflict");
    }
    throw error;
  }
}

async function retirementBlockers(
  tx: Prisma.TransactionClient,
  orgId: string,
  kind: FleetUnitKind,
  id: string
): Promise<Refused | null> {
  const unitWhere = kind === "truck" ? { truckId: id } : { trailerId: id };
  const drivers = await tx.driver.findMany({
    where: { orgId, status: "Active", ...unitWhere },
    select: { id: true, name: true },
    orderBy: { name: "asc" },
  });
  if (drivers.length > 0) return refuse("drivers-assigned", { drivers });
  const trips = await tx.trip.count({
    where: { orgId, status: { in: [...ACTIVE_TRIP_STATUSES] }, ...unitWhere },
  });
  if (trips > 0) return refuse("active-trips", { trips });
  const loads = await tx.load.count({
    where: { orgId, status: { in: [...ACTIVE_LOAD_STATUSES] }, ...unitWhere },
  });
  if (loads > 0) return refuse("active-loads", { loads });
  return null;
}

/** Retire (`archived: true`) or restore (`archived: false`) a unit. Retiring
 *  is refused while a driver, an active trip or an active load still points
 *  at the unit; restoring is refused when the unit number is meanwhile
 *  carried by another live unit (the partial unique index decides). */
export async function setUnitArchived<K extends FleetUnitKind>(
  tx: Prisma.TransactionClient,
  orgId: string,
  kind: K,
  id: string,
  archived: boolean
): Promise<UnitResult<K>> {
  const current = await findUnit(tx, orgId, kind, id);
  if (!current) return refuse("not-found");
  if (archived) {
    if (current.archivedAt) return refuse("archived");
    const blocked = await retirementBlockers(tx, orgId, kind, id);
    if (blocked) return blocked;
  } else if (!current.archivedAt) {
    return refuse("not-archived");
  }

  const data = { archivedAt: archived ? new Date() : null };
  await tx.$executeRaw`SAVEPOINT fleet_unit_archive`;
  try {
    const updated = kind === "truck"
      ? await tx.truck.update({ where: { id, orgId }, data })
      : await tx.trailer.update({ where: { id, orgId }, data });
    await tx.$executeRaw`RELEASE SAVEPOINT fleet_unit_archive`;
    return { ok: true, unit: updated as UnitOf<K>, before: { archivedAt: current.archivedAt } };
  } catch (error) {
    if (isUniqueViolation(error)) {
      await tx.$executeRaw`ROLLBACK TO SAVEPOINT fleet_unit_archive`;
      return refuse("unit-number-conflict");
    }
    throw error;
  }
}
