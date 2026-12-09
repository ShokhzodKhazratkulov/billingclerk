import "server-only";
import type { Prisma } from "@prisma/client";
import { DIRECT_LOAD_SELECT, TRIP_SELECT, type WorkLoadRow, type DirectLoadRow, type TripRow, type InspectionRow, type VehicleRow } from "./trip-work-select";
import { isDriverCollectionMethod, collectionStageForMethod } from "@/lib/collection-method";
import { resolveCustomerInspectionPolicy } from "@/lib/external-inspection/policy";

import { isCodOutcome, type CodOutcome } from "@/lib/cod-outcome";
import {
  ACTIVE_WORK_PAGE_SIZE,
  ACTIVE_WORK_TRIP_STATUSES,
  CLOSED_LOAD_STATUSES,
  isActiveDriverWork,
} from "@/lib/mobile/active-work";
import { toDayStringUTC } from "@/lib/date-utils";
import { MoneyError, type Cents } from "@/lib/money";
import type {
  MobileDirectWorkLoad,
  MobileTripWorkCod,
  MobileTripWorkInspection,
  MobileTripWorkLoad,
  MobileTripWorkMovement,
  MobileTripWorkResponse,
  MobileTripWorkStop,
  MobileTripWorkTrip,
  MobileTripWorkVehicle,
} from "@/lib/mobile/trip-work-contract";
import { MOBILE_TRIP_WORK_STATUSES } from "@/lib/mobile/trip-work-contract";
import { vinLastSix } from "@/lib/mobile/vin-visibility";
import {
  DRIVER_WORKFLOW_STATES,
  initialWorkflowState,
  workflowView,
  type DriverWorkflowState,
} from "@/lib/mobile/workflow-contract";
import type { MovementStatus, TripStopStatus } from "@/lib/trips/vocabulary";
import { withOrg } from "@/lib/with-org";

export interface MobileTripWorkActor {
  orgId: string;
  driverId: string;
}

function iso(value: Date | null): string | null {
  return value?.toISOString() ?? null;
}

function nonNegativeCents(value: number, field: string): Cents {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new MoneyError(`${field} must be a non-negative integer cents value`);
  }
  return value;
}

function projectInspection(row: InspectionRow): MobileTripWorkInspection {
  return {
    id: row.id,
    loadId: row.loadId,
    vehicleId: row.vehicleId,
    status: row.status,
    pickupSignedAt: iso(row.pickupSignedAt),
    deliverySignedAt: iso(row.deliverySignedAt),
    pickupConditionNoDamageAt: iso(row.pickupConditionNoDamageAt),
    deliveryConditionNoDamageAt: iso(row.deliveryConditionNoDamageAt),
    photos: row.photos.map(({ phase, angle }) => ({ phase, angle })),
  };
}

function projectVehicle(row: VehicleRow): MobileTripWorkVehicle {
  return {
    id: row.id,
    position: row.position,
    vehicleInfo: row.vehicleInfo,
    rawVin: row.rawVin,
    normalizedVin: row.normalizedVin,
    vinLast6: vinLastSix(row.rawVin ?? row.normalizedVin),
    vehicleType: row.vehicleType,
    vehicleColor: row.vehicleColor,
    vehicleWeightLbs: row.vehicleWeightLbs,
    vehicleDimensions: row.vehicleDimensions,
    vehicleLotNumber: row.vehicleLotNumber,
    needsReview: row.needsReview,
  };
}

function projectCod(row: WorkLoadRow): MobileTripWorkCod {
  if (!isDriverCollectionMethod(row.paymentMethod)) {
    return { required: false, amountDueCents: null, collection: null };
  }

  const amountDueCents = row.collectionAmountCents != null
    ? nonNegativeCents(row.collectionAmountCents, `Load ${row.id} collection amount`)
    : row.paymentMethod === "COD" && row.compensation?.allocationStatus === "Confirmed"
    ? nonNegativeCents(
        row.compensation.allocatedGrossCents,
        `Load ${row.id} COD amountDueCents`
      )
    : null;
  const collection = row.codCollection;
  return {
    required: true,
    paymentMethod: row.paymentMethod,
    collectionStage: collectionStageForMethod(row.paymentMethod) ?? undefined,
    payer: row.collectionPayer ?? null,
    instrument: row.collectionInstrument ?? null,
    amountDueCents,
    collection: collection
      ? {
          id: collection.id,
          driverId: collection.driverId,
          amountCents: nonNegativeCents(
            collection.amountCents,
            `Load ${row.id} COD collection amountCents`
          ),
          outcome: (isCodOutcome(collection.outcome)
            ? collection.outcome
            : "other") as CodOutcome,
          note: collection.note,
          collectedOn: toDayStringUTC(collection.collectedOn),
          reportedAt: collection.reportedAt.toISOString(),
          acknowledgedAt: iso(collection.acknowledgedAt),
          collectionStage: collection.collectionStage === "Pickup" ? "Pickup" : "Delivery",
          paymentInstrument: collection.paymentInstrument,
          paymentReference: collection.paymentReference,
          collectedAt: iso(collection.collectedAt),
          reviewedByUserId: collection.reviewedByUserId,
          reviewNote: collection.reviewNote,
          tripScope:
            collection.tripId && collection.stopId && collection.movementId
              ? {
                  tripId: collection.tripId,
                  stopId: collection.stopId,
                  movementId: collection.movementId,
                }
              : null,
        }
      : null,
  };
}

function workCargoPolicy(row: WorkLoadRow) {
  return resolveCustomerInspectionPolicy({ storedPolicy: row.cargoInspectionPolicy,
    customerProviderId: row.customer?.cargoInspectionProviderId ?? null,
    externalReference: row.order?.externalOrderId ?? null, capableClient: true,
    unstarted: row.status === "Pending" && !row.driverWorkflow && row.inspections.length === 0,
    now: new Date(),
  });
}

function commonLoadFacts(row: WorkLoadRow) {
  return {
    cargoInspectionPolicy: workCargoPolicy(row),
    id: row.id,
    loadNumber: row.loadNumber,
    status: row.status,
    origin: row.origin,
    destination: row.destination,
    originAddress: row.originAddress,
    destinationAddress: row.destinationAddress,
    originContact: row.originContact,
    destinationContact: row.destinationContact,
    originLat: row.originLat,
    originLng: row.originLng,
    destinationLat: row.destLat,
    destinationLng: row.destLng,
    pickupDate: iso(row.pickupDate),
    deliveryDate: iso(row.deliveryDate),
    promisedDeliveryDate: iso(row.promisedDeliveryDate),
    customerName: row.customerName,
    pickupNotes: row.pickupNotes,
    deliveryNotes: row.deliveryNotes,
    specialInstructions: row.specialInstructions,
    delayReason: row.delayReason,
    needsReview: row.needsReview,
  };
}

function confirmedLoadPay(row: WorkLoadRow): Cents | null {
  return row.compensation?.allocationStatus === "Confirmed"
    ? nonNegativeCents(
        row.compensation.driverPayCents,
        `Load ${row.id} driverPayCents`
      )
    : null;
}

function projectDirectLoad(
  row: DirectLoadRow,
  driverId: string
): MobileDirectWorkLoad {
  const latestInspection = row.inspections[0] ?? null;
  const persistedState =
    row.driverWorkflow?.driverId === driverId &&
    DRIVER_WORKFLOW_STATES.includes(
      row.driverWorkflow.state as DriverWorkflowState
    )
      ? (row.driverWorkflow.state as DriverWorkflowState)
      : null;
  const workflow = workflowView(
    persistedState ??
      initialWorkflowState({
        loadStatus: row.status,
        pickupSignedAt: latestInspection?.pickupSignedAt,
      }),
    persistedState ? row.driverWorkflow?.vehicleId ?? null : null,
    workCargoPolicy(row) ? "external" : "native"
  );

  return {
    ...commonLoadFacts(row),
    kind: "direct",
    driverPayCents: confirmedLoadPay(row),
    cod: projectCod(row),
    vehicles: row.assignedVehicles.map(projectVehicle),
    inspections: row.inspections.map(projectInspection),
    workflow,
  };
}

function projectTripLoad(
  row: TripRow["tripLoads"][number],
  tripDriverId: string
): MobileTripWorkLoad {
  return {
    ...commonLoadFacts(row.load),
    tripLoadId: row.id,
    addedAt: row.addedAt.toISOString(),
    assignmentMatchesTripDriver: row.load.driverId === tripDriverId,
    cod: projectCod(row.load),
    inspections: row.load.inspections.map(projectInspection),
  };
}

function projectStop(row: TripRow["stops"][number]): MobileTripWorkStop {
  return {
    id: row.id,
    sequence: row.sequence,
    locationType: row.locationType,
    purpose: row.purpose,
    name: row.name,
    address: row.address,
    city: row.city,
    state: row.state,
    postalCode: row.postalCode,
    contactName: row.contactName,
    contactPhone: row.contactPhone,
    latitude: row.latitude,
    longitude: row.longitude,
    appointmentStart: iso(row.appointmentStart),
    appointmentEnd: iso(row.appointmentEnd),
    plannedArrivalAt: iso(row.plannedArrivalAt),
    actualArrivalAt: iso(row.actualArrivalAt),
    actualDepartureAt: iso(row.actualDepartureAt),
    status: row.status as TripStopStatus,
    driverNotes: row.driverNotes,
    exceptionReason: row.exceptionReason,
  };
}

function projectMovement(
  row: TripRow["movements"][number]
): MobileTripWorkMovement {
  return {
    id: row.id,
    tripLoadId: row.tripLoadId,
    loadId: row.loadId,
    vehicleId: row.vehicleId,
    pickupStopId: row.pickupStopId,
    deliveryStopId: row.deliveryStopId,
    status: row.status as MovementStatus,
    deckPosition: row.deckPosition,
    loadingSequence: row.loadingSequence,
    unloadingSequence: row.unloadingSequence,
    capacityUnits: row.capacityUnits,
    pickedUpAt: iso(row.pickedUpAt),
    deliveredAt: iso(row.deliveredAt),
    exceptionCode: row.exceptionCode,
    exceptionNote: row.exceptionNote,
    vehicle: projectVehicle(row.vehicle),
  };
}

function projectAnchor(
  type: string | null,
  name: string | null,
  address: string | null,
  latitude: number | null,
  longitude: number | null
) {
  return [type, name, address, latitude, longitude].some((value) => value !== null)
    ? { type, name, address, latitude, longitude }
    : null;
}

function projectTrip(row: TripRow, driverId: string): MobileTripWorkTrip {
  return {
    id: row.id,
    tripNumber: row.tripNumber,
    name: row.name,
    status: row.status as MobileTripWorkTrip["status"],
    version: row.version,
    plannedStartAt: iso(row.plannedStartAt),
    plannedEndAt: iso(row.plannedEndAt),
    actualStartAt: iso(row.actualStartAt),
    actualEndAt: iso(row.actualEndAt),
    releasedAt: iso(row.releasedAt),
    driverAcknowledgedAt: iso(row.driverAcknowledgedAt),
    allDeliveredAt: iso(row.allDeliveredAt),
    plannedMiles: row.plannedMiles,
    actualMiles: row.actualMiles,
    startAnchor: projectAnchor(
      row.startAnchorType,
      row.startAnchorName,
      row.startAnchorAddress,
      row.startAnchorLat,
      row.startAnchorLng
    ),
    endAnchor: projectAnchor(
      row.endAnchorType,
      row.endAnchorName,
      row.endAnchorAddress,
      row.endAnchorLat,
      row.endAnchorLng
    ),
    truck: row.truck,
    trailer: row.trailer,
    driverPayCents: row.compensations[0]
      ? nonNegativeCents(
          row.compensations[0].driverPayCents,
          `Trip ${row.id} driverPayCents`
        )
      : null,
    stops: row.stops.map(projectStop),
    movements: row.movements.map(projectMovement),
    loads: row.tripLoads.map((load) => projectTripLoad(load, driverId)),
  };
}

/**
 * Read every current work owner for one authenticated driver from one database
 * snapshot. Direct exclusion is broader by design: any active Trip membership
 * in the org owns the child, even while its Load.driverId is drifting. Trip
 * inclusion remains scoped to the authenticated driver, so drift is surfaced
 * on the owning driver's Trip and never resurrected as executable Direct work
 * for another driver.
 */
export async function readMobileTripWork(
  actor: MobileTripWorkActor
): Promise<MobileTripWorkResponse> {
  // Two DIFFERENT questions: who OWNS this freight, and which Trips this driver
  // works in the native workspace. `Completed` separates them — a closed Trip
  // still owns its loads (the workflow writer refuses `trip_owned`) but is no
  // longer a workspace, and is not in the wire enum.
  const anyActiveTripOwner = {
    orgId: actor.orgId,
    status: { in: [...ACTIVE_WORK_TRIP_STATUSES] },
  } satisfies Prisma.TripWhereInput;
  const driverWorkspaceTrips = {
    orgId: actor.orgId,
    driverId: actor.driverId,
    status: { in: [...MOBILE_TRIP_WORK_STATUSES] },
  } satisfies Prisma.TripWhereInput;

  return withOrg(
    actor.orgId,
    async (tx) => {
      const [directRows, tripRows] = await Promise.all([
        tx.load.findMany({
          where: {
            orgId: actor.orgId,
            driverId: actor.driverId,
            // `Load.status` is the AUTHORITY: four writers set it and only the
            // native workflow path also advances `LoadWorkflow.state`, so a
            // load closed from the office keeps a live workflow row forever.
            // Without this filter that row came back as Direct work on every
            // refresh and the driver could not clear it (D-2026-0908-33).
            // prisma-not-ok: Load.status is NOT NULL — no rows dropped (C-1).
            status: { notIn: [...CLOSED_LOAD_STATUSES] },
            tripLoads: {
              // Any active Trip owns execution, even while dispatcher edits
              // have temporarily drifted the child Load to another driver.
              // Falling back to Direct would create a second executor whose
              // server writer correctly refuses `trip_owned`.
              none: { removedAt: null, trip: anyActiveTripOwner },
            },
          },
          orderBy: [
            { pickupDate: "asc" },
            { updatedAt: "desc" },
            { id: "asc" },
          ],
          // Bounded by the SAME constant as the loads route: an unbounded read
          // here was a third way the two surfaces could disagree.
          take: ACTIVE_WORK_PAGE_SIZE,
          select: DIRECT_LOAD_SELECT,
        }),
        tx.trip.findMany({
          where: driverWorkspaceTrips,
          orderBy: [
            { plannedStartAt: "asc" },
            { tripNumber: "asc" },
            { id: "asc" },
          ],
          select: TRIP_SELECT,
        }),
      ]);

      return {
        // The status filter cannot see a STALE workflow row, so the predicate
        // the phone uses runs once here on the projected wire shape.
        directLoads: directRows
          .map((row) => projectDirectLoad(row, actor.driverId))
          .filter((load) =>
            isActiveDriverWork({
              status: load.status,
              workflowState: load.workflow.state,
            })
          ),
        trips: tripRows.map((row) => projectTrip(row, actor.driverId)),
      };
    },
    { isolationLevel: "RepeatableRead" }
  );
}
