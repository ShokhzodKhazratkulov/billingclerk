import { externalInspectionPolicySchema } from "@billingclerk/shared/external-inspection/contract";
import { z } from 'zod';
import type { Cents } from '@billingclerk/shared/money';
import type { MobileTripWorkResponse } from '@billingclerk/shared/mobile/trip-work-contract';
import { MOBILE_TRIP_WORK_STATUSES } from '@billingclerk/shared/mobile/trip-work-contract';
import {
  MOVEMENT_STATUSES,
  TRIP_STOP_STATUSES,
} from '@billingclerk/shared/trips/vocabulary';
import {
  DRIVER_WORKFLOW_COMMANDS,
  DRIVER_WORKFLOW_STATES,
} from '@billingclerk/shared/mobile/workflow-contract';

const nullableString = z.string().nullable();
const nullableNumber = z.number().finite().nullable();
const centsSchema = z
  .number()
  .int()
  .nonnegative()
  .transform((value) => value as Cents);

const inspectionSchema = z.object({
  id: z.string().min(1),
  loadId: z.string().min(1),
  vehicleId: nullableString,
  status: z.string(),
  pickupSignedAt: nullableString,
  deliverySignedAt: nullableString,
  pickupConditionNoDamageAt: nullableString,
  deliveryConditionNoDamageAt: nullableString,
  photos: z.array(
    z.object({
      phase: z.string(),
      angle: nullableString,
    })
  ),
});

const vehicleSchema = z.object({
  id: z.string().min(1),
  position: z.number().int().nonnegative(),
  vehicleInfo: nullableString,
  rawVin: nullableString,
  normalizedVin: nullableString,
  vinLast6: nullableString,
  vehicleType: nullableString,
  vehicleColor: nullableString,
  vehicleWeightLbs: z.number().int().nonnegative().nullable(),
  vehicleDimensions: nullableString,
  vehicleLotNumber: nullableString,
  needsReview: z.boolean(),
});

const codSchema = z.object({
  paymentMethod: z.enum(["COP", "COD"]).optional(),
  collectionStage: z.enum(["Pickup", "Delivery"]).optional(),
  payer: nullableString.optional(),
  instrument: nullableString.optional(),
  required: z.boolean(),
  amountDueCents: centsSchema.nullable(),
  collection: z
    .object({
      id: z.string().min(1),
      driverId: z.string().min(1),
      amountCents: centsSchema,
      outcome: z.enum(['full', 'none', 'partial', 'office', 'other']),
      note: nullableString,
      collectedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      reportedAt: z.string(),
      acknowledgedAt: nullableString,
      collectionStage: z.enum(["Pickup", "Delivery"]).optional(),
      paymentInstrument: nullableString.optional(),
      paymentReference: nullableString.optional(),
      collectedAt: nullableString.optional(),
      reviewedByUserId: nullableString.optional(),
      reviewNote: nullableString.optional(),
      tripScope: z
        .object({
          tripId: z.string().min(1),
          stopId: z.string().min(1),
          movementId: z.string().min(1),
        })
        .nullable()
        .default(null),
    })
    .nullable(),
});

const commonLoadShape = {
  cargoInspectionPolicy: externalInspectionPolicySchema.nullable().optional(),
  id: z.string().min(1),
  loadNumber: nullableString,
  status: z.string(),
  origin: z.string(),
  destination: z.string(),
  originAddress: nullableString,
  destinationAddress: nullableString,
  originContact: nullableString,
  destinationContact: nullableString,
  originLat: nullableNumber,
  originLng: nullableNumber,
  destinationLat: nullableNumber,
  destinationLng: nullableNumber,
  pickupDate: nullableString,
  deliveryDate: nullableString,
  promisedDeliveryDate: nullableString,
  customerName: z.string(),
  pickupNotes: nullableString,
  deliveryNotes: nullableString,
  specialInstructions: nullableString,
  delayReason: nullableString,
  needsReview: z.boolean(),
};

const workflowSchema = z.object({
  state: z.enum(DRIVER_WORKFLOW_STATES),
  nextCommand: z.enum(DRIVER_WORKFLOW_COMMANDS).nullable(),
  nextActionLabel: nullableString,
  completedSteps: z.number().int().nonnegative(),
  totalSteps: z.number().int().positive(),
  vehicleId: nullableString,
});

const directLoadSchema = z.object({
  ...commonLoadShape,
  kind: z.literal('direct'),
  driverPayCents: centsSchema.nullable(),
  cod: codSchema,
  vehicles: z.array(vehicleSchema),
  inspections: z.array(inspectionSchema),
  workflow: workflowSchema,
});

const tripLoadSchema = z.object({
  ...commonLoadShape,
  tripLoadId: z.string().min(1),
  addedAt: z.string(),
  // Older durable snapshots predate this proof. Missing fails closed for that
  // load without discarding the driver's entire offline Trip workspace.
  assignmentMatchesTripDriver: z.boolean().default(false),
  cod: codSchema,
  inspections: z.array(inspectionSchema),
});

const stopSchema = z.object({
  id: z.string().min(1),
  sequence: z.number().int().positive(),
  locationType: nullableString,
  purpose: nullableString,
  name: z.string(),
  address: nullableString,
  city: nullableString,
  state: nullableString,
  postalCode: nullableString,
  contactName: nullableString,
  contactPhone: nullableString,
  latitude: nullableNumber,
  longitude: nullableNumber,
  appointmentStart: nullableString,
  appointmentEnd: nullableString,
  plannedArrivalAt: nullableString,
  actualArrivalAt: nullableString,
  actualDepartureAt: nullableString,
  status: z.enum(TRIP_STOP_STATUSES),
  driverNotes: nullableString,
  exceptionReason: nullableString,
});

const movementSchema = z.object({
  id: z.string().min(1),
  tripLoadId: z.string().min(1),
  loadId: z.string().min(1),
  vehicleId: z.string().min(1),
  pickupStopId: z.string().min(1),
  deliveryStopId: z.string().min(1),
  status: z.enum(MOVEMENT_STATUSES),
  deckPosition: nullableString,
  loadingSequence: z.number().int().nullable(),
  unloadingSequence: z.number().int().nullable(),
  capacityUnits: z.number().int().positive(),
  pickedUpAt: nullableString,
  deliveredAt: nullableString,
  exceptionCode: nullableString,
  exceptionNote: nullableString,
  vehicle: vehicleSchema,
});

const resourceSchema = z.object({
  id: z.string().min(1),
  unitNumber: z.string(),
  status: z.string(),
});

const anchorSchema = z.object({
  type: nullableString,
  name: nullableString,
  address: nullableString,
  latitude: nullableNumber,
  longitude: nullableNumber,
});

const tripSchema = z.object({
  id: z.string().min(1),
  tripNumber: z.string().min(1),
  name: nullableString,
  status: z.enum(MOBILE_TRIP_WORK_STATUSES),
  version: z.number().int().nonnegative(),
  plannedStartAt: nullableString,
  plannedEndAt: nullableString,
  actualStartAt: nullableString,
  actualEndAt: nullableString,
  releasedAt: nullableString,
  driverAcknowledgedAt: nullableString,
  allDeliveredAt: nullableString,
  plannedMiles: z.number().finite().nonnegative().nullable(),
  actualMiles: z.number().finite().nonnegative().nullable(),
  startAnchor: anchorSchema.nullable(),
  endAnchor: anchorSchema.nullable(),
  truck: resourceSchema.nullable(),
  trailer: resourceSchema
    .extend({ nominalVehicleCapacity: z.number().int().positive().nullable() })
    .nullable(),
  driverPayCents: centsSchema.nullable(),
  stops: z.array(stopSchema),
  movements: z.array(movementSchema),
  loads: z.array(tripLoadSchema),
});

/** Authoritative, cached driver work boundary. Unknown server keys are stripped. */
export const tripWorkSchema: z.ZodType<MobileTripWorkResponse> = z.object({
  directLoads: z.array(directLoadSchema),
  trips: z.array(tripSchema),
});
