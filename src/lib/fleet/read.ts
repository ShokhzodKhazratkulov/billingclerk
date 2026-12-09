import "server-only";
/**
 * Readers for the /fleet workspace (FLT-9, Wave D). Called inside the route's
 * withOrg transaction; the explicit `orgId` predicate is the defense-in-depth
 * with-org.ts requires (RLS is the floor). Human identifiers (driver names,
 * unit numbers) are joined here so the table never renders a cuid (C-63).
 *
 * OPEN DEFECTS are counted from PtiDefect rows on COMPLETED inspections that
 * NAME the unit (truck or trailer). A DVIR is filed against the combination,
 * so a defect counts for both units it was filed under; the org-wide summary
 * counts each defect once. `PtiDefect.status` is closed-vocabulary and
 * NOT NULL (Open | Repaired | DeferredSafe), so the `in:` filter drops nothing.
 *
 * DOCUMENTS DUE are NOT computed here: listExpiringDocuments (compliance-
 * expiring.ts) is the one authority for "due" and opens its own withOrg; the
 * route composes the two reads (fleetDocsAttentionByUnit below is the pure
 * fold over its rows).
 */
import type { Prisma, Trailer, Truck } from "@prisma/client";
import { addDaysUTC, startOfDayUTC, toDayStringUTC } from "@/lib/date-utils";
import type { ExpiringDocumentRow } from "@/lib/compliance-shared";
import type { FleetUnitKind } from "./validation";

const OPEN_DEFECT_STATUSES = ["Open", "DeferredSafe"] as const;
export const UNIT_INSPECTIONS_CAP = 200;

export interface UnitDriverRef { id: string; name: string }
export interface UnitDocsAttention { due: number; expired: number }

/** Per-unit computed columns the list and the detail share. */
export interface UnitDerived {
  drivers: UnitDriverRef[];
  openDefects: number;
}

export type FleetTruckRow = Truck & UnitDerived & { kind: "truck" };
export type FleetTrailerRow = Trailer & UnitDerived & { kind: "trailer" };

export interface FleetUnitsResult {
  trucks: FleetTruckRow[];
  trailers: FleetTrailerRow[];
}

export interface FleetSummaryCounts {
  activeTrucks: number;
  activeTrailers: number;
  outOfService: number;
  archived: number;
  /** Distinct open defects on completed inspections, org-wide (each once). */
  openDefects: number;
}

async function activeDriverRefs(
  tx: Prisma.TransactionClient,
  orgId: string
): Promise<{ byTruck: Map<string, UnitDriverRef[]>; byTrailer: Map<string, UnitDriverRef[]> }> {
  const drivers = await tx.driver.findMany({
    where: { orgId, status: "Active" },
    select: { id: true, name: true, truckId: true, trailerId: true },
    orderBy: { name: "asc" },
  });
  const byTruck = new Map<string, UnitDriverRef[]>();
  const byTrailer = new Map<string, UnitDriverRef[]>();
  for (const d of drivers) {
    const ref = { id: d.id, name: d.name };
    if (d.truckId) byTruck.set(d.truckId, [...(byTruck.get(d.truckId) ?? []), ref]);
    if (d.trailerId) byTrailer.set(d.trailerId, [...(byTrailer.get(d.trailerId) ?? []), ref]);
  }
  return { byTruck, byTrailer };
}

interface DefectCounts { byTruck: Map<string, number>; byTrailer: Map<string, number>; total: number }

async function openDefectCounts(tx: Prisma.TransactionClient, orgId: string): Promise<DefectCounts> {
  // Only inspections that reported defects can carry open ones (hasDefects is
  // server-re-derived at submit, pti.ts), which keeps this scan proportional
  // to problems rather than to the DVIR history.
  const inspections = await tx.ptiInspection.findMany({
    where: { orgId, status: "Completed", hasDefects: true },
    select: {
      truckId: true,
      trailerId: true,
      _count: { select: { defects: { where: { status: { in: [...OPEN_DEFECT_STATUSES] } } } } },
    },
  });
  const byTruck = new Map<string, number>();
  const byTrailer = new Map<string, number>();
  let total = 0;
  for (const i of inspections) {
    const n = i._count.defects;
    if (n === 0) continue;
    total += n;
    if (i.truckId) byTruck.set(i.truckId, (byTruck.get(i.truckId) ?? 0) + n);
    if (i.trailerId) byTrailer.set(i.trailerId, (byTrailer.get(i.trailerId) ?? 0) + n);
  }
  return { byTruck, byTrailer, total };
}

export async function listFleetUnits(
  tx: Prisma.TransactionClient,
  orgId: string,
  query: { includeArchived: boolean }
): Promise<FleetUnitsResult> {
  // Selection is `archivedAt: null`, never `{ not: }` (C-1).
  const liveness = query.includeArchived ? {} : { archivedAt: null };
  const [trucks, trailers, drivers, defects] = await Promise.all([
    tx.truck.findMany({ where: { orgId, ...liveness }, orderBy: { unitNumber: "asc" } }),
    tx.trailer.findMany({ where: { orgId, ...liveness }, orderBy: { unitNumber: "asc" } }),
    activeDriverRefs(tx, orgId),
    openDefectCounts(tx, orgId),
  ]);
  return {
    trucks: trucks.map((t) => ({
      ...t,
      kind: "truck" as const,
      drivers: drivers.byTruck.get(t.id) ?? [],
      openDefects: defects.byTruck.get(t.id) ?? 0,
    })),
    trailers: trailers.map((t) => ({
      ...t,
      kind: "trailer" as const,
      drivers: drivers.byTrailer.get(t.id) ?? [],
      openDefects: defects.byTrailer.get(t.id) ?? 0,
    })),
  };
}

export async function fleetSummaryCounts(tx: Prisma.TransactionClient, orgId: string): Promise<FleetSummaryCounts> {
  const [activeTrucks, activeTrailers, oosTrucks, oosTrailers, archivedTrucks, archivedTrailers, defects] =
    await Promise.all([
      tx.truck.count({ where: { orgId, archivedAt: null } }),
      tx.trailer.count({ where: { orgId, archivedAt: null } }),
      tx.truck.count({ where: { orgId, archivedAt: null, status: "OutOfService" } }),
      tx.trailer.count({ where: { orgId, archivedAt: null, status: "OutOfService" } }),
      // prisma-not-ok: archivedAt is the tombstone; a NULL is a LIVE unit and must be excluded here.
      tx.truck.count({ where: { orgId, archivedAt: { not: null } } }),
      // prisma-not-ok: same tombstone semantics as the truck count above.
      tx.trailer.count({ where: { orgId, archivedAt: { not: null } } }),
      openDefectCounts(tx, orgId),
    ]);
  return {
    activeTrucks,
    activeTrailers,
    outOfService: oosTrucks + oosTrailers,
    archived: archivedTrucks + archivedTrailers,
    openDefects: defects.total,
  };
}

/** Pure fold: expiring rows (scope="due" — every row here IS due for its own
 *  category) → per-unit { due, expired }. Keyed "Truck:<id>" / "Trailer:<id>". */
export function fleetDocsAttentionByUnit(rows: ReadonlyArray<ExpiringDocumentRow>): Record<string, UnitDocsAttention> {
  const out: Record<string, UnitDocsAttention> = {};
  for (const row of rows) {
    if (row.subjectType !== "Truck" && row.subjectType !== "Trailer") continue;
    const key = `${row.subjectType}:${row.subjectId}`;
    const entry = out[key] ?? { due: 0, expired: 0 };
    if (row.daysLeft < 0) entry.expired += 1;
    else entry.due += 1;
    out[key] = entry;
  }
  return out;
}

export interface UnitInspectionStats {
  last30Days: number;
  last: {
    id: string;
    type: string;
    shiftDate: string;
    safeToOperate: boolean;
    hasDefects: boolean;
    odometer: number | null;
    driverName: string;
  } | null;
  /** The newest odometer any DVIR captured for the unit (trucks only carry one). */
  latestOdometer: { miles: number; shiftDate: string } | null;
}

export type UnitDetail =
  | { kind: "truck"; unit: Truck; derived: UnitDerived; inspections: UnitInspectionStats }
  | { kind: "trailer"; unit: Trailer; derived: UnitDerived; inspections: UnitInspectionStats };

async function unitInspectionStats(
  tx: Prisma.TransactionClient,
  orgId: string,
  kind: FleetUnitKind,
  id: string
): Promise<UnitInspectionStats> {
  const unitWhere = kind === "truck" ? { truckId: id } : { trailerId: id };
  const since = startOfDayUTC(addDaysUTC(new Date(), -30));
  const [last30Days, last, odometerRow] = await Promise.all([
    tx.ptiInspection.count({ where: { orgId, status: "Completed", shiftDate: { gte: since }, ...unitWhere } }),
    tx.ptiInspection.findFirst({
      where: { orgId, status: "Completed", ...unitWhere },
      orderBy: [{ shiftDate: "desc" }, { completedAt: "desc" }],
      select: {
        id: true, type: true, shiftDate: true, safeToOperate: true, hasDefects: true, odometer: true,
        driver: { select: { name: true } },
      },
    }),
    tx.ptiInspection.findFirst({
      // prisma-not-ok: a DVIR with no odometer typed cannot be the latest reading; excluding NULL is the point.
      where: { orgId, status: "Completed", odometer: { not: null }, ...unitWhere },
      orderBy: [{ shiftDate: "desc" }, { completedAt: "desc" }],
      select: { odometer: true, shiftDate: true },
    }),
  ]);
  return {
    last30Days,
    last: last
      ? {
          id: last.id,
          type: last.type,
          shiftDate: toDayStringUTC(last.shiftDate),
          safeToOperate: last.safeToOperate,
          hasDefects: last.hasDefects,
          odometer: last.odometer,
          driverName: last.driver.name,
        }
      : null,
    latestOdometer:
      odometerRow && odometerRow.odometer !== null
        ? { miles: odometerRow.odometer, shiftDate: toDayStringUTC(odometerRow.shiftDate) }
        : null,
  };
}

/** The detail page's read. Archived units ARE readable by id (the row is
 *  history, and restore lives on this page). Cross-org is null → 404. */
export async function readUnit(
  tx: Prisma.TransactionClient,
  orgId: string,
  kind: FleetUnitKind,
  id: string
): Promise<UnitDetail | null> {
  const unit = kind === "truck"
    ? await tx.truck.findFirst({ where: { id, orgId } })
    : await tx.trailer.findFirst({ where: { id, orgId } });
  if (!unit) return null;
  const [drivers, defects, inspections] = await Promise.all([
    activeDriverRefs(tx, orgId),
    openDefectCounts(tx, orgId),
    unitInspectionStats(tx, orgId, kind, id),
  ]);
  const derived: UnitDerived = kind === "truck"
    ? { drivers: drivers.byTruck.get(id) ?? [], openDefects: defects.byTruck.get(id) ?? 0 }
    : { drivers: drivers.byTrailer.get(id) ?? [], openDefects: defects.byTrailer.get(id) ?? 0 };
  return kind === "truck"
    ? { kind, unit: unit as Truck, derived, inspections }
    : { kind, unit: unit as Trailer, derived, inspections };
}

export interface UnitInspectionRow {
  id: string;
  type: string;
  shiftDate: string;
  driverName: string;
  odometer: number | null;
  durationSec: number;
  hasDefects: boolean;
  safeToOperate: boolean;
  openDefects: number;
  status: string;
}

/** The unit's DVIR history over `days` (summary rows, newest first, capped
 *  at UNIT_INSPECTIONS_CAP + a `truncated` flag). Voided inspections are
 *  listed with their status so the history is honest about what was filed. */
export async function listUnitInspections(
  tx: Prisma.TransactionClient,
  orgId: string,
  kind: FleetUnitKind,
  id: string,
  query: { days: number }
): Promise<{ items: UnitInspectionRow[]; truncated: boolean }> {
  const unitWhere = kind === "truck" ? { truckId: id } : { trailerId: id };
  const since = startOfDayUTC(addDaysUTC(new Date(), -query.days));
  const rows = await tx.ptiInspection.findMany({
    where: { orgId, shiftDate: { gte: since }, ...unitWhere },
    select: {
      id: true, type: true, shiftDate: true, odometer: true, durationSec: true, hasDefects: true,
      safeToOperate: true, status: true,
      driver: { select: { name: true } },
      _count: { select: { defects: { where: { status: { in: [...OPEN_DEFECT_STATUSES] } } } } },
    },
    orderBy: [{ shiftDate: "desc" }, { completedAt: "desc" }],
    take: UNIT_INSPECTIONS_CAP + 1,
  });
  const truncated = rows.length > UNIT_INSPECTIONS_CAP;
  return {
    truncated,
    items: (truncated ? rows.slice(0, UNIT_INSPECTIONS_CAP) : rows).map((r) => ({
      id: r.id,
      type: r.type,
      shiftDate: toDayStringUTC(r.shiftDate),
      driverName: r.driver.name,
      odometer: r.odometer,
      durationSec: r.durationSec,
      hasDefects: r.hasDefects,
      safeToOperate: r.safeToOperate,
      openDefects: r._count.defects,
      status: r.status,
    })),
  };
}
