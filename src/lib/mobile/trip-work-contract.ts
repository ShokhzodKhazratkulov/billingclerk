import type { ExternalInspectionPolicy } from "../external-inspection/contract";
import type { CollectionStage } from "../collection-method";
/**
 * Client-safe contract for a driver's complete work snapshot.
 *
 * ZERO SERVER IMPORTS (C-8). This file is the one declaration of the Trip work
 * wire shape. Native code may import it without pulling Prisma, `withOrg`, the
 * database adapter, or Node built-ins into the Expo bundle.
 *
 * Money is deliberately narrow. A driver may see confirmed driver pay and the
 * cash due/collected for a COD load; customer gross for ordinary BILL freight
 * is not part of this contract.
 */
import type { CodOutcome } from "../cod-outcome";
import type { Cents } from "../money";
import {
  NATIVE_TRIP_WORKSPACE_STATUSES,
  type NativeTripWorkspaceStatus,
} from "./active-work";
import type { MovementStatus, TripStopStatus } from "../trips/vocabulary";
import type { DriverWorkflowView } from "./workflow-contract";

/**
 * Exactly the Trip states included beside Direct work in the native snapshot.
 *
 * An ALIAS, not a second list. `active-work.ts` owns every trip-status set in
 * the product (D-2026-0908-33); this name survives because it is the wire enum
 * `apps/mobile/src/lib/trip-work-schema.ts` validates against and the key set
 * of the client's trip-priority table.
 */
export const MOBILE_TRIP_WORK_STATUSES = NATIVE_TRIP_WORKSPACE_STATUSES;
export type MobileTripWorkStatus = NativeTripWorkspaceStatus;

export interface MobileTripWorkInspectionPhoto {
  phase: string;
  angle: string | null;
}

/** Operational evidence only; storage keys and signatures never cross here. */
export interface MobileTripWorkInspection {
  id: string;
  loadId: string;
  vehicleId: string | null;
  status: string;
  pickupSignedAt: string | null;
  deliverySignedAt: string | null;
  pickupConditionNoDamageAt: string | null;
  deliveryConditionNoDamageAt: string | null;
  photos: MobileTripWorkInspectionPhoto[];
}

export interface MobileTripWorkVehicle {
  id: string;
  position: number;
  vehicleInfo: string | null;
  rawVin: string | null;
  normalizedVin: string | null;
  vinLast6: string | null;
  vehicleType: string | null;
  vehicleColor: string | null;
  vehicleWeightLbs: number | null;
  vehicleDimensions: string | null;
  vehicleLotNumber: string | null;
  needsReview: boolean;
}

export interface MobileTripWorkCodCollection {
  collectionStage?: CollectionStage;
  paymentInstrument?: string | null;
  paymentReference?: string | null;
  collectedAt?: string | null;
  reviewedByUserId?: string | null;
  reviewNote?: string | null;
  id: string;
  driverId: string;
  amountCents: Cents;
  outcome: CodOutcome;
  note: string | null;
  /** Day-grain UTC string (YYYY-MM-DD), never a device-local Date. */
  collectedOn: string;
  reportedAt: string;
  acknowledgedAt: string | null;
  /** Null for Direct work; exact immutable authority for a Trip COD report. */
  tripScope: {
    tripId: string;
    stopId: string;
    movementId: string;
  } | null;
}

export interface MobileTripWorkCod {
  paymentMethod?: "COP" | "COD";
  collectionStage?: CollectionStage;
  payer?: string | null;
  instrument?: string | null;
  required: boolean;
  /** Confirmed allocated customer cash due, and null for every non-COD load. */
  amountDueCents: Cents | null;
  collection: MobileTripWorkCodCollection | null;
}

interface MobileTripWorkLoadFacts {
  cargoInspectionPolicy?: ExternalInspectionPolicy | null;
  id: string;
  loadNumber: string | null;
  status: string;
  origin: string;
  destination: string;
  originAddress: string | null;
  destinationAddress: string | null;
  originContact: string | null;
  destinationContact: string | null;
  originLat: number | null;
  originLng: number | null;
  destinationLat: number | null;
  destinationLng: number | null;
  pickupDate: string | null;
  deliveryDate: string | null;
  promisedDeliveryDate: string | null;
  customerName: string;
  pickupNotes: string | null;
  deliveryNotes: string | null;
  specialInstructions: string | null;
  delayReason: string | null;
  needsReview: boolean;
}

export interface MobileDirectWorkLoad extends MobileTripWorkLoadFacts {
  kind: "direct";
  /** Confirmed LoadCompensation pay only; null is unknown, never fabricated 0. */
  driverPayCents: Cents | null;
  cod: MobileTripWorkCod;
  vehicles: MobileTripWorkVehicle[];
  inspections: MobileTripWorkInspection[];
  workflow: DriverWorkflowView;
}

export interface MobileTripWorkLoad extends MobileTripWorkLoadFacts {
  tripLoadId: string;
  addedAt: string;
  /** False when the child Load no longer belongs to this Trip's driver. */
  assignmentMatchesTripDriver: boolean;
  cod: MobileTripWorkCod;
  inspections: MobileTripWorkInspection[];
}

export interface MobileTripWorkStop {
  id: string;
  sequence: number;
  locationType: string | null;
  purpose: string | null;
  name: string;
  address: string | null;
  city: string | null;
  state: string | null;
  postalCode: string | null;
  contactName: string | null;
  contactPhone: string | null;
  latitude: number | null;
  longitude: number | null;
  appointmentStart: string | null;
  appointmentEnd: string | null;
  plannedArrivalAt: string | null;
  actualArrivalAt: string | null;
  actualDepartureAt: string | null;
  status: TripStopStatus;
  driverNotes: string | null;
  exceptionReason: string | null;
}

export interface MobileTripWorkMovement {
  id: string;
  tripLoadId: string;
  loadId: string;
  vehicleId: string;
  pickupStopId: string;
  deliveryStopId: string;
  status: MovementStatus;
  deckPosition: string | null;
  loadingSequence: number | null;
  unloadingSequence: number | null;
  capacityUnits: number;
  pickedUpAt: string | null;
  deliveredAt: string | null;
  exceptionCode: string | null;
  exceptionNote: string | null;
  vehicle: MobileTripWorkVehicle;
}

export interface MobileTripWorkResource {
  id: string;
  unitNumber: string;
  status: string;
}

export interface MobileTripWorkTrip {
  id: string;
  tripNumber: string;
  name: string | null;
  status: MobileTripWorkStatus;
  version: number;
  plannedStartAt: string | null;
  plannedEndAt: string | null;
  actualStartAt: string | null;
  actualEndAt: string | null;
  releasedAt: string | null;
  driverAcknowledgedAt: string | null;
  allDeliveredAt: string | null;
  plannedMiles: number | null;
  actualMiles: number | null;
  startAnchor: {
    type: string | null;
    name: string | null;
    address: string | null;
    latitude: number | null;
    longitude: number | null;
  } | null;
  endAnchor: {
    type: string | null;
    name: string | null;
    address: string | null;
    latitude: number | null;
    longitude: number | null;
  } | null;
  truck: MobileTripWorkResource | null;
  trailer: (MobileTripWorkResource & {
    nominalVehicleCapacity: number | null;
  }) | null;
  /** Confirmed TripCompensation pay only; child-load pay is never repeated. */
  driverPayCents: Cents | null;
  stops: MobileTripWorkStop[];
  movements: MobileTripWorkMovement[];
  loads: MobileTripWorkLoad[];
}

export interface MobileTripWorkResponse {
  directLoads: MobileDirectWorkLoad[];
  trips: MobileTripWorkTrip[];
}
