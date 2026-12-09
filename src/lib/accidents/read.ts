import "server-only";

import { Prisma } from "@prisma/client";
import { CLAIM_LIVE_STATUSES } from "@/lib/claims/claim-kinds";
import { csvEscape } from "@/lib/table-export";
import {
  REGISTER_CSV_HEADER,
  registerCsvRow,
  type AccidentRow,
} from "./register-view";
import { dotRecordability } from "./rules";
import type { AccidentListQuery } from "./validation";
import type { DriverCondition, Preventability } from "./vocabulary";
import { parseCargoVinSnapshot } from "./cargo-snapshot";

type Tx = Prisma.TransactionClient;

const ACCIDENT_SELECT = {
  id: true,
  accidentNumber: true,
  occurredOn: true,
  occurredTime: true,
  state: true,
  city: true,
  locationNote: true,
  driverId: true,
  driverNameSnapshot: true,
  truckId: true,
  trailerId: true,
  tripId: true,
  loadId: true,
  fatalities: true,
  injuries: true,
  towAway: true,
  hazmatRelease: true,
  driverCondition: true,
  policeAgency: true,
  policeReportNumber: true,
  driverReceivedMovingTrafficCitationWithin32Hours: true,
  operatedOnPublicRoadInCommerce: true,
  part382CoveredAndSafetySensitive: true,
  excludedActivityOnly: true,
  drugTestRequired: true,
  drugTestCompletedOn: true,
  preventability: true,
  cargoVinSnapshot: true,
  narrative: true,
  archivedAt: true,
  version: true,
  recordedByEmail: true,
  createdAt: true,
  updatedAt: true,
  truck: { select: { unitNumber: true } },
  trailer: { select: { unitNumber: true } },
  trip: { select: { tripNumber: true } },
  load: { select: { loadNumber: true } },
  policeReportVersion: {
    select: {
      id: true,
      filename: true,
      recordedByEmail: true,
      createdAt: true,
    },
  },
  policeReports: {
    orderBy: [{ attachedAt: "desc" as const }, { id: "desc" as const }],
    select: {
      attachedAt: true,
      docVersion: {
        select: {
          id: true,
          filename: true,
          recordedByEmail: true,
          createdAt: true,
        },
      },
    },
  },
  _count: {
    select: {
      claims: { where: { status: { in: [...CLAIM_LIVE_STATUSES] } } },
    },
  },
} satisfies Prisma.AccidentSelect;

type AccidentRecord = Prisma.AccidentGetPayload<{
  select: typeof ACCIDENT_SELECT;
}>;

function iso(value: Date | null): string | null {
  return value?.toISOString() ?? null;
}

function projectAccident(row: AccidentRecord): AccidentRow {
  return {
    id: row.id,
    accidentNumber: row.accidentNumber,
    occurredOn: row.occurredOn.toISOString(),
    occurredTime: row.occurredTime,
    state: row.state,
    city: row.city,
    locationNote: row.locationNote,
    driverId: row.driverId,
    driverNameSnapshot: row.driverNameSnapshot,
    truckId: row.truckId,
    truckUnitNumber: row.truck?.unitNumber ?? null,
    trailerId: row.trailerId,
    trailerUnitNumber: row.trailer?.unitNumber ?? null,
    tripId: row.tripId,
    tripNumber: row.trip?.tripNumber ?? null,
    loadId: row.loadId,
    loadNumber: row.load?.loadNumber ?? null,
    fatalities: row.fatalities,
    injuries: row.injuries,
    towAway: row.towAway,
    hazmatRelease: row.hazmatRelease,
    driverCondition: row.driverCondition as DriverCondition,
    policeAgency: row.policeAgency,
    policeReportNumber: row.policeReportNumber,
    driverReceivedMovingTrafficCitationWithin32Hours:
      row.driverReceivedMovingTrafficCitationWithin32Hours,
    operatedOnPublicRoadInCommerce:
      row.operatedOnPublicRoadInCommerce,
    part382CoveredAndSafetySensitive:
      row.part382CoveredAndSafetySensitive,
    excludedActivityOnly: row.excludedActivityOnly,
    drugTestRequired: row.drugTestRequired,
    drugTestCompletedOn: iso(row.drugTestCompletedOn),
    preventability: row.preventability as Preventability | null,
    cargoVinSnapshot: parseCargoVinSnapshot(row.cargoVinSnapshot, row.id),
    narrative: row.narrative,
    policeReport: row.policeReportVersion
      ? {
          versionId: row.policeReportVersion.id,
          filename: row.policeReportVersion.filename,
          recordedByEmail: row.policeReportVersion.recordedByEmail,
          createdAt: row.policeReportVersion.createdAt.toISOString(),
        }
      : null,
    policeReports: row.policeReports.map((report) => ({
      versionId: report.docVersion.id,
      filename: report.docVersion.filename,
      recordedByEmail: report.docVersion.recordedByEmail,
      createdAt: report.docVersion.createdAt.toISOString(),
      attachedAt: report.attachedAt.toISOString(),
    })),
    archivedAt: iso(row.archivedAt),
    version: row.version,
    recordedByEmail: row.recordedByEmail,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    claimCount: row._count.claims,
  };
}

function accidentWhere(
  orgId: string,
  query: AccidentListQuery
): Prisma.AccidentWhereInput {
  const from = query.from ? new Date(`${query.from}T00:00:00.000Z`) : null;
  const to = query.to ? new Date(`${query.to}T00:00:00.000Z`) : null;
  return {
    orgId,
    ...(query.includeArchived ? {} : { archivedAt: null }),
    ...(query.driverId ? { driverId: query.driverId } : {}),
    ...(query.truckId ? { truckId: query.truckId } : {}),
    ...(query.loadId ? { loadId: query.loadId } : {}),
    ...(query.tripId ? { tripId: query.tripId } : {}),
    ...(from || to
      ? {
          occurredOn: {
            ...(from ? { gte: from } : {}),
            ...(to ? { lte: to } : {}),
          },
        }
      : {}),
  };
}

export interface AccidentListPage {
  items: AccidentRow[];
  nextCursor: string | null;
}

export async function listAccidents(
  tx: Tx,
  orgId: string,
  query: AccidentListQuery
): Promise<AccidentListPage> {
  const where = accidentWhere(orgId, query);
  if (query.cursor) {
    const cursor = await tx.accident.findFirst({
      where: { ...where, id: query.cursor },
      select: { id: true },
    });
    if (!cursor) return { items: [], nextCursor: null };
  }

  const wanted = query.take + 1;
  const batchSize = Math.min(200, Math.max(50, wanted * 2));
  const matches: AccidentRecord[] = [];
  let cursor = query.cursor;

  while (matches.length < wanted) {
    const batch = await tx.accident.findMany({
      where,
      orderBy: [{ occurredOn: "desc" }, { accidentNumber: "desc" }],
      take: batchSize,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: ACCIDENT_SELECT,
    });
    for (const row of batch) {
      if (
        query.recordable === undefined ||
        (query.recordable
          ? dotRecordability(row) === "Recordable"
          : dotRecordability(row) === "NotRecordable")
      ) {
        matches.push(row);
        if (matches.length === wanted) break;
      }
    }
    if (batch.length < batchSize || matches.length === wanted) break;
    cursor = batch.at(-1)?.id;
  }

  const page = matches.slice(0, query.take).map(projectAccident);
  return {
    items: page,
    nextCursor: matches.length > query.take ? page.at(-1)?.id ?? null : null,
  };
}

export async function readAccident(
  tx: Tx,
  orgId: string,
  id: string
): Promise<AccidentRow | null> {
  const row = await tx.accident.findFirst({
    where: { id, orgId },
    select: ACCIDENT_SELECT,
  });
  return row ? projectAccident(row) : null;
}

export async function registerRows(
  tx: Tx,
  orgId: string,
  window: { from: Date; to: Date },
  recordableOnly: boolean
): Promise<AccidentRow[]> {
  const rows = await tx.accident.findMany({
    where: {
      orgId,
      archivedAt: null,
      occurredOn: { gte: window.from, lte: window.to },
    },
    orderBy: [{ occurredOn: "desc" }, { accidentNumber: "desc" }],
    select: ACCIDENT_SELECT,
  });
  return rows
    .filter(
      (row) => !recordableOnly || dotRecordability(row) === "Recordable"
    )
    .map(projectAccident);
}

export function buildRegisterCsv(rows: readonly AccidentRow[]): string {
  return [REGISTER_CSV_HEADER, ...rows.map(registerCsvRow)]
    .map((row) => row.map(csvEscape).join(","))
    .join("\n");
}
