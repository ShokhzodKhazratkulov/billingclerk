import "server-only";

import type { Prisma } from "@prisma/client";
import { addDaysUTC, parseDateDayStrict } from "@/lib/date-utils";
import { EARNING_KINDS } from "@/lib/settlement-kinds";
import type {
  TripBuilderCandidateReasonCode,
  TripBuilderLoadCandidate,
} from "./types";

const ACTIVE_SETTLEMENT_STATUSES = ["Draft", "Finalized", "Paid"] as const;

const builderLoadSelect = {
  id: true,
  loadNumber: true,
  customerName: true,
  origin: true,
  originAddress: true,
  originType: true,
  originLat: true,
  originLng: true,
  destination: true,
  destinationAddress: true,
  destinationType: true,
  destLat: true,
  destLng: true,
  status: true,
  vehicleCount: true,
  boardPosition: true,
  driverId: true,
  orderId: true,
  settledOnSettlementId: true,
  compensation: {
    select: { allocatedGrossCents: true, allocationStatus: true },
  },
  driverWorkflow: { select: { state: true } },
  tripLoads: {
    where: { removedAt: null },
    select: { id: true, tripId: true },
  },
  assignedVehicles: {
    where: { voidedAt: null },
    orderBy: [{ position: "asc" as const }, { id: "asc" as const }],
    select: {
      id: true,
      movements: {
        where: { removedAt: null },
        take: 1,
        select: { id: true, tripId: true },
      },
    },
  },
} satisfies Prisma.LoadSelect;

export type TripBuilderLoadRow = Prisma.LoadGetPayload<{ select: typeof builderLoadSelect }>;

export interface DriverDayBounds {
  start: Date;
  endExclusive: Date;
  endInclusive: Date;
}

export function driverDayBounds(pickupDate: string): DriverDayBounds {
  const start = parseDateDayStrict(pickupDate);
  if (!start) throw new Error(`Invalid pickup date ${pickupDate}`);
  const endExclusive = addDaysUTC(start, 1);
  return { start, endExclusive, endInclusive: new Date(endExclusive.getTime() - 1) };
}

export async function readDriverDayBuilderRows(
  tx: Prisma.TransactionClient,
  orgId: string,
  driverId: string,
  pickupDate: string
): Promise<{ rows: TripBuilderLoadRow[]; settledLoadIds: Set<string> }> {
  const bounds = driverDayBounds(pickupDate);
  const rows = await tx.load.findMany({
    where: {
      orgId,
      OR: [
        { driverId },
        { driverId: null },
      ],
      pickupDate: { gte: bounds.start, lt: bounds.endExclusive },
    },
    orderBy: [{ boardPosition: "asc" }, { loadNumber: "asc" }, { id: "asc" }],
    select: builderLoadSelect,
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
  return {
    rows,
    settledLoadIds: new Set(
      earningRows.flatMap(({ loadId }) => (loadId ? [loadId] : []))
    ),
  };
}

export function builderCandidateReason(
  row: TripBuilderLoadRow,
  settledLoadIds: ReadonlySet<string>
): TripBuilderCandidateReasonCode {
  if (row.status === "Cancelled" || row.status === "Delivered") {
    return "cancelled_or_delivered";
  }
  if (row.status !== "Pending") return "load_not_pending";
  if (
    row.tripLoads.length > 0 ||
    row.assignedVehicles.some(({ movements }) => movements.length > 0)
  ) {
    return "already_in_trip";
  }
  if (row.driverWorkflow && row.driverWorkflow.state !== "Assigned") {
    return "workflow_started";
  }
  if (row.settledOnSettlementId || settledLoadIds.has(row.id)) {
    return "already_settled";
  }
  if (row.assignedVehicles.length === 0) return "vehicle_identity_missing";
  if (
    row.vehicleCount < 1 ||
    row.assignedVehicles.length !== row.vehicleCount
  ) {
    return "vehicle_manifest_incomplete";
  }
  return "eligible_move_to_trip";
}

export function isBuilderCandidateEligible(
  row: TripBuilderLoadRow,
  settledLoadIds: ReadonlySet<string>
): boolean {
  return builderCandidateReason(row, settledLoadIds) === "eligible_move_to_trip";
}

export function builderCandidate(
  row: TripBuilderLoadRow,
  settledLoadIds: ReadonlySet<string>
): TripBuilderLoadCandidate {
  const code = builderCandidateReason(row, settledLoadIds);
  const messages: Record<TripBuilderCandidateReasonCode, string> = {
    eligible_move_to_trip: row.driverId == null
      ? "Ready to stage. Haulspan assigns it to this driver only when the Trip is released."
      : "Ready to move from Direct dispatch into this Trip.",
    cancelled_or_delivered: "This load is already cancelled or delivered.",
    load_not_pending: "Only Pending booked freight can enter a new Trip.",
    already_in_trip: "This load or one of its vehicles already belongs to another Trip.",
    workflow_started: "The driver has already started this load's direct workflow.",
    already_settled: "This load is already part of driver payroll.",
    vehicle_identity_missing: "Add the load's Vehicle record before building its movement plan.",
    vehicle_manifest_incomplete: "The active Vehicle manifest must exactly match this load before planning capacity.",
  };
  return {
    id: row.id,
    loadNumber: row.loadNumber,
    customerName: row.customerName,
    origin: row.origin,
    destination: row.destination,
    status: row.status,
    vehicleCount: row.vehicleCount,
    activeVehicleCount: row.assignedVehicles.length,
    grossCents:
      row.compensation?.allocationStatus === "Confirmed"
        ? row.compensation.allocatedGrossCents
        : null,
    billingHref: `/billing?load=${encodeURIComponent(row.id)}`,
    assignmentState: row.driverId == null ? "unassigned" : "selected_driver",
    eligibility: { eligible: code === "eligible_move_to_trip", code, message: messages[code] },
  };
}
