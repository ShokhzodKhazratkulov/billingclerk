import "server-only";

import type { Prisma } from "@prisma/client";
import { EARNING_KINDS } from "@/lib/settlement-kinds";
import { tripGrossCents } from "./economics";
import type { TripListQuery } from "./contract";
import type {
  TripActivityDetail,
  TripDetail,
  TripDocumentDetail,
  TripListItem,
  TripLoadSummary,
  TripMovementDetail,
  TripStopSummary,
  UnplannedFreightItem,
  UnplannedFreightReasonCode,
  UnplannedFreightResponse,
} from "./types";
import type { MovementStatus, TripStatus, TripStopStatus } from "./vocabulary";
import { pinnedCapacityOverride } from "./capacity-override";
import { parseTripIdentifier } from "./identifier";
import { readTripReadiness } from "./readiness-read";
import { readTripCloseout } from "./closeout-read";
import { readTripRouteSourceTx } from "./route-plan-server";

const ACTIVE_SETTLEMENT_STATUSES = ["Draft", "Finalized", "Paid"] as const;

const tripWorkspaceInclude = {
  driver: { select: { id: true, name: true, status: true } },
  truck: { select: { id: true, unitNumber: true, status: true } },
  trailer: {
    select: {
      id: true,
      unitNumber: true,
      status: true,
      nominalVehicleCapacity: true,
    },
  },
  stops: {
    orderBy: { sequence: "asc" as const },
    select: {
      id: true,
      sequence: true,
      name: true,
      city: true,
      state: true,
      purpose: true,
      status: true,
      appointmentStart: true,
      appointmentEnd: true,
      plannedArrivalAt: true,
      actualArrivalAt: true,
      actualDepartureAt: true,
    },
  },
  tripLoads: {
    where: { removedAt: null },
    orderBy: { addedAt: "asc" as const },
    select: {
      load: {
        select: {
          id: true,
          loadNumber: true,
          customerName: true,
          status: true,
          vehicleCount: true,
          compensation: {
            select: { allocatedGrossCents: true, allocationStatus: true },
          },
          operationsExceptions: {
            where: { status: { in: ["Open", "Acknowledged"] } },
            select: { id: true },
          },
        },
      },
    },
  },
  compensations: {
    where: { status: "Confirmed" },
    orderBy: { confirmedAt: "desc" as const },
    take: 1,
    select: { driverPayCents: true },
  },
} satisfies Prisma.TripInclude;

type TripWorkspaceRow = Prisma.TripGetPayload<{ include: typeof tripWorkspaceInclude }>;

function iso(value: Date | null): string | null {
  return value?.toISOString() ?? null;
}

function knownTripGross(row: TripWorkspaceRow): number | null {
  const loads = row.tripLoads.map(({ load }) => ({
    id: load.id,
    compensation: load.compensation,
  }));
  if (loads.length === 0) return null;
  if (loads.some(({ compensation }) => compensation?.allocationStatus !== "Confirmed")) {
    return null;
  }
  return tripGrossCents(loads);
}

function stopSummary(stop: TripWorkspaceRow["stops"][number]): TripStopSummary {
  return {
    id: stop.id,
    sequence: stop.sequence,
    name: stop.name,
    city: stop.city,
    state: stop.state,
    purpose: stop.purpose,
    status: stop.status as TripStopStatus,
    appointmentStartAt: iso(stop.appointmentStart),
    appointmentEndAt: iso(stop.appointmentEnd),
    plannedArrivalAt: iso(stop.plannedArrivalAt),
    actualArrivalAt: iso(stop.actualArrivalAt),
    actualDepartureAt: iso(stop.actualDepartureAt),
  };
}

function loadSummary(load: TripWorkspaceRow["tripLoads"][number]["load"]): TripLoadSummary {
  return {
    id: load.id,
    loadNumber: load.loadNumber,
    customerName: load.customerName,
    status: load.status,
    vehicleCount: load.vehicleCount,
    billingHref: `/billing?load=${encodeURIComponent(load.id)}`,
  };
}

function listItem(row: TripWorkspaceRow): TripListItem {
  const loads = row.tripLoads.map(({ load }) => load);
  return {
    id: row.id,
    tripNumber: row.tripNumber,
    name: row.name,
    status: row.status as TripStatus,
    version: row.version,
    driverId: row.driverId,
    truckId: row.truckId,
    trailerId: row.trailerId,
    plannedStartAt: iso(row.plannedStartAt),
    plannedEndAt: iso(row.plannedEndAt),
    plannedMiles: row.plannedMiles,
    loadCount: loads.length,
    stopCount: row.stops.length,
    grossCents: knownTripGross(row),
    driver: row.driver
      ? { id: row.driver.id, label: row.driver.name, status: row.driver.status }
      : null,
    truck: row.truck
      ? { id: row.truck.id, label: row.truck.unitNumber, status: row.truck.status }
      : null,
    trailer: row.trailer
      ? {
          id: row.trailer.id,
          label: row.trailer.unitNumber,
          status: row.trailer.status,
          nominalVehicleCapacity: row.trailer.nominalVehicleCapacity,
        }
      : null,
    stops: row.stops.map(stopSummary),
    loads: loads.map(loadSummary),
    vehicleCount: loads.reduce((total, load) => total + load.vehicleCount, 0),
    exceptionCount: loads.reduce(
      (total, load) => total + load.operationsExceptions.length,
      0
    ),
    estimatedDriverPayCents: row.compensations[0]?.driverPayCents ?? null,
  };
}

/** Shared Trip-list scope for the board and its analytics. */
export function tripWhere(orgId: string, filters: TripListQuery): Prisma.TripWhereInput {
  const plannedStartAt =
    filters.plannedFrom || filters.plannedTo
      ? {
          ...(filters.plannedFrom ? { gte: new Date(filters.plannedFrom) } : {}),
          ...(filters.plannedTo ? { lte: new Date(filters.plannedTo) } : {}),
        }
      : undefined;
  return {
    orgId,
    ...(filters.status ? { status: filters.status } : {}),
    ...(filters.driverId ? { driverId: filters.driverId } : {}),
    ...(plannedStartAt ? { plannedStartAt } : {}),
  };
}

export async function readTripList(
  tx: Prisma.TransactionClient,
  orgId: string,
  filters: TripListQuery = {}
): Promise<TripListItem[]> {
  const rows = await tx.trip.findMany({
    where: tripWhere(orgId, filters),
    orderBy: [{ plannedStartAt: "asc" }, { tripNumber: "asc" }],
    include: tripWorkspaceInclude,
  });
  return rows.map(listItem);
}

const tripDetailInclude = {
  ...tripWorkspaceInclude,
  movements: {
    where: { removedAt: null },
    orderBy: { createdAt: "asc" as const },
    select: {
      id: true,
      loadId: true,
      vehicleId: true,
      pickupStopId: true,
      deliveryStopId: true,
      capacityUnits: true,
      status: true,
      vehicle: {
        select: { position: true, normalizedVin: true, rawVin: true, vehicleInfo: true },
      },
    },
  },
  commands: {
    orderBy: { createdAt: "desc" as const },
    take: 100,
    select: {
      id: true,
      command: true,
      channel: true,
      createdAt: true,
      versionAfter: true,
    },
  },
} satisfies Prisma.TripInclude;

type TripDetailRow = Prisma.TripGetPayload<{ include: typeof tripDetailInclude }>;

function movementDetail(movement: TripDetailRow["movements"][number]): TripMovementDetail {
  const vehicleLabel =
    movement.vehicle.normalizedVin ||
    movement.vehicle.rawVin ||
    movement.vehicle.vehicleInfo ||
    `Vehicle ${movement.vehicle.position}`;
  return {
    id: movement.id,
    loadId: movement.loadId,
    vehicleId: movement.vehicleId,
    vehicleLabel,
    pickupStopId: movement.pickupStopId,
    deliveryStopId: movement.deliveryStopId,
    capacityUnits: movement.capacityUnits,
    status: movement.status as MovementStatus,
  };
}

function activityDetail(command: TripDetailRow["commands"][number]): TripActivityDetail {
  return {
    id: command.id,
    command: command.command,
    channel: command.channel,
    createdAt: command.createdAt.toISOString(),
    versionAfter: command.versionAfter,
  };
}

function anchor(type: string | null, name: string | null, address: string | null) {
  return type || name || address ? { type, name, address } : null;
}

/**
 * Scope a Trip lookup by EITHER the internal row id or the human Trip code a
 * dispatcher actually shares. `orgId` is always ANDed in: the code is a
 * per-tenant sequence (`@@unique([orgId, tripNumber])`), so another org's
 * `TRIP-000002` must miss here and 404 rather than leak (C-1).
 */
export function tripIdentifierWhere(
  orgId: string,
  identifier: string
): Prisma.TripWhereInput {
  const parsed = parseTripIdentifier(identifier);
  return parsed.kind === "tripNumber"
    ? { orgId, tripNumber: parsed.value }
    : { orgId, id: parsed.value };
}

export async function readTripDetail(
  tx: Prisma.TransactionClient,
  orgId: string,
  identifier: string
): Promise<TripDetail | null> {
  const row = await tx.trip.findFirst({
    where: tripIdentifierWhere(orgId, identifier),
    include: tripDetailInclude,
  });
  if (!row) return null;
  // Every downstream read is keyed by the RESOLVED row id, never by the
  // identifier the caller passed — a Trip-code deep link must load the same
  // readiness/closeout/route authority the id form loads.
  const tripId = row.id;

  const [documentRows, readiness, closeout, routeSource] = await Promise.all([tx.document.findMany({
    where: {
      orgId,
      loadId: { in: row.tripLoads.map(({ load }) => load.id) },
    },
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      loadId: true,
      filename: true,
      kind: true,
      source: true,
      createdAt: true,
      gmailSource: {
        select: { gmailConnectionId: true, gmailThreadId: true },
      },
    },
  // Read with the pinned override so a Ready Trip is not drawn as capacity-
  // blocked by the very rule an operator already overrode.
  }), readTripReadiness(tx, orgId, tripId, pinnedCapacityOverride(row)),
  readTripCloseout(tx, orgId, tripId),
  readTripRouteSourceTx(tx, orgId, tripId, row.version)]);
  if (!readiness || !closeout || !routeSource) return null;
  const loadNumberById = new Map(
    row.tripLoads.map(({ load }) => [load.id, load.loadNumber] as const)
  );
  const documents: TripDocumentDetail[] = documentRows.flatMap((document) => {
    if (!document.loadId) return [];
    return [{
      id: document.id,
      loadId: document.loadId,
      loadNumber: loadNumberById.get(document.loadId) ?? null,
      filename: document.filename,
      kind: document.kind,
      source: document.source,
      createdAt: document.createdAt.toISOString(),
      billingHref: `/billing?load=${encodeURIComponent(document.loadId)}`,
      emailHref: document.gmailSource
        ? `/emails?account=${encodeURIComponent(document.gmailSource.gmailConnectionId)}` +
          `&thread_id=${encodeURIComponent(document.gmailSource.gmailThreadId)}`
        : null,
    }];
  });

  return {
    ...listItem(row),
    routeSourceFingerprint: routeSource.sourceFingerprint,
    startAnchor: anchor(row.startAnchorType, row.startAnchorName, row.startAnchorAddress),
    endAnchor: anchor(row.endAnchorType, row.endAnchorName, row.endAnchorAddress),
    actualStartAt: iso(row.actualStartAt),
    actualEndAt: iso(row.actualEndAt),
    releasedAt: iso(row.releasedAt),
    driverAcknowledgedAt: iso(row.driverAcknowledgedAt),
    allDeliveredAt: iso(row.allDeliveredAt),
    completedAt: iso(row.completedAt),
    cancelledAt: iso(row.cancelledAt),
    cancellationReason: row.cancellationReason,
    movements: row.movements.map(movementDetail),
    documents,
    activity: row.commands.map(activityDetail),
    closeout,
    capacity: readiness.capacity,
    readiness,
  };
}

function eligibility(
  code: UnplannedFreightReasonCode
): UnplannedFreightItem["eligibility"] {
  const messages: Record<UnplannedFreightReasonCode, string> = {
    eligible: "Ready to add to a Trip.",
    cancelled_or_delivered: "This load is already cancelled or delivered.",
    already_in_trip: "This load already belongs to an active Trip.",
    workflow_started: "The driver has already started direct execution for this load.",
    already_settled: "This load is already part of driver payroll.",
    directly_dispatched: "Move this direct driver assignment to the Trip before planning it.",
  };
  return {
    eligible: code === "eligible",
    code,
    message: messages[code],
    moveRequired: code === "directly_dispatched",
  };
}

export async function readUnplannedFreight(
  tx: Prisma.TransactionClient,
  orgId: string
): Promise<UnplannedFreightResponse> {
  const rows = await tx.load.findMany({
    // prisma-not-ok: Load.status is NOT NULL; terminal loads are intentionally excluded.
    where: { orgId, status: { notIn: ["Cancelled", "Delivered"] } },
    orderBy: [{ pickupDate: "asc" }, { createdAt: "asc" }],
    take: 250,
    select: {
      id: true,
      loadNumber: true,
      customerName: true,
      origin: true,
      destination: true,
      pickupDate: true,
      status: true,
      vehicleCount: true,
      driverId: true,
      settledOnSettlementId: true,
      compensation: {
        select: { allocatedGrossCents: true, allocationStatus: true },
      },
      tripLoads: {
        where: { removedAt: null },
        select: { id: true },
      },
      driverWorkflow: { select: { state: true } },
    },
  });
  const loadIds = rows.map(({ id }) => id);
  const earningRows = loadIds.length
    ? await tx.settlementLine.findMany({
        where: {
          orgId,
          loadId: { in: loadIds },
          kind: { in: [...EARNING_KINDS] },
          settlement: { status: { in: [...ACTIVE_SETTLEMENT_STATUSES] } },
        },
        select: { loadId: true },
        distinct: ["loadId"],
      })
    : [];
  const earningLoadIds = new Set(
    earningRows.flatMap(({ loadId }) => (loadId ? [loadId] : []))
  );

  const items = rows.map<UnplannedFreightItem>((row) => {
    let code: UnplannedFreightReasonCode = "eligible";
    // Belt-and-suspenders: the query excludes terminal rows for payload size,
    // while this classifier retains the complete eligibility contract.
    if (row.status === "Cancelled" || row.status === "Delivered") {
      code = "cancelled_or_delivered";
    } else if (row.tripLoads.length > 0) {
      code = "already_in_trip";
    } else if (row.driverWorkflow && row.driverWorkflow.state !== "Assigned") {
      code = "workflow_started";
    } else if (row.settledOnSettlementId || earningLoadIds.has(row.id)) {
      code = "already_settled";
    } else if (row.driverId) {
      code = "directly_dispatched";
    }
    return {
      id: row.id,
      loadNumber: row.loadNumber,
      customerName: row.customerName,
      origin: row.origin,
      destination: row.destination,
      pickupDate: iso(row.pickupDate),
      status: row.status,
      vehicleCount: row.vehicleCount,
      grossCents:
        row.compensation?.allocationStatus === "Confirmed"
          ? row.compensation.allocatedGrossCents
          : null,
      billingHref: `/billing?load=${encodeURIComponent(row.id)}`,
      eligibility: eligibility(code),
    };
  });
  return {
    items,
    eligibleCount: items.filter(({ eligibility: itemEligibility }) => itemEligibility.eligible)
      .length,
  };
}
