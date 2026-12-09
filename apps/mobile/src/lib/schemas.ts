import { externalInspectionPolicySchema } from "@billingclerk/shared/external-inspection/contract";
import { z } from 'zod';

const nullableString = z.string().nullable();

const vehicleExceptionSchema = z.object({
  id: z.string(),
  vehicleId: nullableString,
  code: nullableString,
  status: z.string(),
  summary: z.string(),
  reportedAt: z.string(),
  waivedAt: nullableString,
  waiveReason: nullableString,
});

/**
 * An exception about the LOAD rather than a car on it — no `vehicleId`, because
 * there is no vehicle row to hang it on. Kept as its own shape rather than
 * reusing `vehicleExceptionSchema`, so that a load-level row cannot be handed
 * to anything expecting a vehicle-scoped one.
 */
const loadExceptionSchema = z.object({
  id: z.string(),
  code: nullableString,
  status: z.string(),
  summary: z.string(),
  reportedAt: z.string(),
  waivedAt: nullableString,
  waiveReason: nullableString,
});

const inspectionSummarySchema = z.object({
  id: z.string(),
  status: z.string(),
  // Which VEHICLE this inspection covers. Without it every per-vehicle question
  // the client asks answers "no match", which is how the multi-vehicle routing
  // fix ended up inert against real responses.
  vehicleId: nullableString.optional().default(null),
  pickupSignedAt: nullableString,
  deliverySignedAt: nullableString,
});

const vehicleSchema = z.object({
  id: z.string(),
  vehicleInfo: nullableString,
  // Sent to every role, drivers included (`src/app/api/mobile/v1/loads/route.ts`
  // emits it unconditionally). It reads null only on a snapshot cached by a
  // build older than 7985f22, when the server did redact it. The one surface
  // that must not show it is the observed-VIN capture sheet, and that boundary
  // is enforced in the client by
  // `apps/mobile/src/components/vin-capture-blindness.test.ts` — not here.
  rawVin: nullableString,
  vehicleColor: nullableString,
  // Additive, and tolerant of its absence so a snapshot cached before the
  // field existed still hydrates instead of failing the whole loads parse.
  vinLast6: nullableString.optional().default(null),
  exception: vehicleExceptionSchema.nullable().optional().default(null),
});

const workflowSchema = z.object({
  state: z.enum([
    'Assigned',
    'Acknowledged',
    'PickupArrived',
    'VinVerified',
    'PickupInspected',
    'InTransit',
    'DeliveryArrived',
    'DeliveryInspected',
    'Completed',
    'Cancelled',
  ]),
  nextCommand: z
    .enum([
      'acknowledge',
      'arrive-pickup',
      'validate-vin',
      'confirm-pickup-inspection',
      'start-transit',
      'arrive-delivery',
      'confirm-delivery-inspection',
      'complete',
    ])
    .nullable(),
  nextActionLabel: nullableString,
  completedSteps: z.number().int().min(0),
  totalSteps: z.number().int().positive(),
  vehicleId: nullableString,
});

export const bootstrapSchema = z.object({
  user: z.object({
    id: z.string(),
    name: nullableString,
    email: z.string(),
    image: nullableString,
  }),
  organization: z.object({ id: z.string(), name: z.string() }),
  role: z.enum(['owner', 'admin', 'dispatcher', 'accountant', 'driver', 'readonly']),
  driverId: nullableString,
  driverAvailability: z
    .object({
      availabilityStatus: z.enum(['Available', 'OnLoad', 'OffDuty']),
      availabilityNote: nullableString,
      availabilityUpdatedAt: nullableString,
    })
    .nullable(),
  capabilities: z.array(z.string()),
  mapboxPublicToken: nullableString.optional().default(null),
});

export const loadsSchema = z.object({
  loads: z.array(
    z.object({
      id: z.string(),
      loadNumber: nullableString,
      status: z.string(),
      origin: z.string(),
      destination: z.string(),
      originAddress: nullableString,
      destinationAddress: nullableString,
      originContact: nullableString,
      destinationContact: nullableString,
      // Server-geocoded lane endpoints (#326) — additive and tolerant of
      // their absence so a cached offline snapshot captured before the field
      // existed still hydrates instead of failing the whole loads parse.
      originLat: z.number().nullable().optional().default(null),
      originLng: z.number().nullable().optional().default(null),
      destLat: z.number().nullable().optional().default(null),
      destLng: z.number().nullable().optional().default(null),
      pickupDate: nullableString,
      deliveryDate: nullableString,
      promisedDeliveryDate: nullableString,
      vehicleInfo: nullableString,
      vehicleColor: nullableString,
      vehicleType: nullableString,
      vin: nullableString,
      vinLast6: nullableString.optional().default(null),
      vehicles: z.array(vehicleSchema),
      customerName: z.string(),
      pickupNotes: nullableString,
      deliveryNotes: nullableString,
      specialInstructions: nullableString,
      delayReason: nullableString,
      driver: z
        .object({ id: z.string(), name: z.string(), phone: nullableString })
        .nullable(),
      isCod: z.boolean(),
      paymentMethod: z.string().optional(),
      collectionStage: z.enum(["Pickup", "Delivery"]).nullable().optional(),
      collectionPayer: nullableString.optional(),
      collectionInstrument: nullableString.optional(),
      cargoInspectionPolicy: externalInspectionPolicySchema.nullable().optional(),
      driverPayCents: z.number().int().nullable(),
      codAmountCents: z.number().int().nullable(),
      grossRateCents: z.number().int().nullable(),
      invoiceStatus: nullableString,
      dueDate: nullableString,
      paidAmountCents: z.number().int().nullable(),
      inspection: inspectionSummarySchema.nullable(),
      // THE FIELD THE MULTI-VEHICLE FIX RUNS ON. The server has sent this array
      // since PR #350, but it was never declared here — and a zod object strips
      // what it does not declare, along with `vehicleId` on the singular
      // `inspection`. So on real data every client answer to "which vehicle
      // still needs evidence" collapsed to "all of them", and a driver who
      // signed car 1 of 3 was sent straight back to car 1. The unit tests never
      // saw it because they build MobileLoad objects directly and never cross
      // the parser. Optional, because a snapshot cached before #350 has no key.
      inspections: z.array(inspectionSummarySchema).optional(),
      // Load-level exceptions. Declared for the SAME reason the line above
      // exists: a zod object strips what it does not declare, so an undeclared
      // field the server faithfully sends arrives as nothing and every question
      // asked of it answers "none" — silently, on real data only (C-27). The
      // default keeps a snapshot cached before this field hydrating.
      loadExceptions: z.array(loadExceptionSchema).optional().default([]),
      workflow: workflowSchema,
    })
  ),
});

export const inspectionTokenSchema = z.object({
  inspectionId: z.string(),
  token: z.string(),
  phase: z.enum(['Pickup', 'Delivery']),
});

export const workflowCommandResponseSchema = z.object({
  ok: z.literal(true),
  replayed: z.boolean(),
  workflow: workflowSchema,
  earningsCents: z.number().int().nullable(),
  inspectionId: nullableString,
});

export const stopFeedbackResponseSchema = z.object({
  ok: z.literal(true),
  feedbackId: z.string(),
  replayed: z.boolean(),
});

export const driversSchema = z.array(
  z.object({
    id: z.string(),
    name: z.string(),
    phone: nullableString,
    email: nullableString,
    truckNumber: nullableString,
    type: z.string(),
    status: z.string(),
    trailerType: nullableString,
    operableOnly: z.boolean(),
    unitCount: z.number().int().nullable(),
    weeklyCarCapacity: z.number().int().nullable(),
    availabilityStatus: z.enum(['Available', 'OnLoad', 'OffDuty']),
    availabilityNote: nullableString,
    availabilityUpdatedAt: nullableString,
  })
);

export const loadAssignmentResponseSchema = z
  .object({
    id: z.string(),
    driverId: nullableString,
  })
  .passthrough();

export const loadDelayResponseSchema = z.object({
  delayReason: nullableString,
  delayedAt: nullableString,
});

export const driverStatusResponseSchema = z
  .object({
    id: z.string(),
    status: z.string(),
  })
  .passthrough();

export const phoneCheckinResponseSchema = z.object({ ok: z.literal(true) });

const operationsMessageSchema = z.object({
  id: z.string(),
  authorUserId: z.string(),
  authorDriverId: nullableString,
  authorRole: z.string(),
  authorName: z.string(),
  body: z.string(),
  createdAt: z.string(),
});

export const operationsInboxSchema = z.object({
  conversations: z.array(
    z.object({
      id: z.string(),
      loadId: nullableString,
      loadNumber: nullableString,
      driverId: z.string(),
      driverName: z.string(),
      subject: z.string(),
      lastMessageAt: nullableString,
      messages: z.array(operationsMessageSchema),
    })
  ),
});

export const operationsMessageResponseSchema = z.object({
  ok: z.literal(true),
  conversationId: z.string(),
  messageId: z.string(),
  targetDriverId: z.string(),
  replayed: z.boolean(),
});

export const operationsExceptionsSchema = z.object({
  exceptions: z.array(
    z.object({
      id: z.string(),
      loadId: z.string(),
      driverId: nullableString,
      category: z.string(),
      severity: z.enum(['Low', 'Medium', 'High', 'Critical']),
      summary: z.string(),
      status: z.enum(['Open', 'Acknowledged', 'Resolved']),
      reportedAt: z.string(),
      acknowledgedAt: nullableString,
      resolvedAt: nullableString,
      // Vehicle scope and its office authorization. Additive and tolerant of
      // absence so an older cached response still parses.
      vehicleId: nullableString.optional().default(null),
      code: nullableString.optional().default(null),
      waivedAt: nullableString.optional().default(null),
      waiveReason: nullableString.optional().default(null),
      load: z.object({
        loadNumber: nullableString,
        origin: z.string(),
        destination: z.string(),
      }),
      driver: z.object({ name: z.string() }).nullable(),
    })
  ),
});

export const operationsExceptionResponseSchema = z.object({
  ok: z.literal(true),
  exceptionId: z.string(),
  replayed: z.boolean(),
});

export const operationsExceptionUpdateResponseSchema = z.object({
  ok: z.literal(true),
  exceptionId: z.string(),
  status: z.string(),
  replayed: z.boolean(),
});

export const driverAvailabilityResponseSchema = z.object({
  ok: z.literal(true),
  driver: z.object({
    id: z.string(),
    availabilityStatus: z.enum(['Available', 'OnLoad', 'OffDuty']),
    availabilityNote: nullableString,
    availabilityUpdatedAt: nullableString,
  }),
});

export const locationSharesSchema = z.object({
  shares: z.array(
    z.object({
      id: z.string(),
      loadId: z.string(),
      driverId: z.string(),
      status: z.string(),
      consentedAt: z.string(),
      lastCheckinAt: nullableString,
      load: z.object({
        loadNumber: nullableString,
        origin: z.string(),
        destination: z.string(),
        checkins: z.array(
          z.object({
            lat: z.number().nullable(),
            lng: z.number().nullable(),
            accuracy: z.number().nullable(),
            createdAt: z.string(),
          })
        ),
      }),
      driver: z.object({ name: z.string() }),
    })
  ),
});

export const locationShareResponseSchema = z.object({
  ok: z.literal(true),
  sessionId: z.string(),
  status: z.enum(['Active', 'Stopped']),
  replayed: z.boolean(),
});

export const operationsActivitySchema = z.object({
  events: z.array(
    z.object({
      id: z.string(),
      kind: z.enum([
        'audit',
        'exception',
        'location',
        'message',
        'workflow',
      ]),
      label: z.string(),
      detail: nullableString,
      actor: nullableString,
      createdAt: z.string(),
    })
  ),
});

export const mobileDeviceResponseSchema = z.object({
  ok: z.literal(true),
  device: z.object({
    id: z.string(),
    installationId: z.string(),
    status: z.string(),
    lastSeenAt: z.string(),
  }),
});

export const mobileDeviceRevokeResponseSchema = z.object({
  ok: z.literal(true),
  revoked: z.boolean(),
});

const settlementCents = z.number().int();
const settlementMagnitudeCents = settlementCents.nonnegative();

export const latestSettlementResponseSchema = z.object({
  statement: z
    .object({
      id: z.string(),
      status: z.enum(['Finalized', 'Paid']),
      meta: z.object({
        statementNumber: z.number().int().positive().nullable(),
        payrollId: nullableString,
        workPeriodLabel: z.string(),
        totalTrips: z.number().int().nonnegative(),
        totalMiles: z.number().nonnegative(),
        milesCoverageLabel: z.string(),
      }),
      moneySummary: z.object({
        carryAware: z.boolean(),
        loadGrossCents: settlementMagnitudeCents,
        earningCents: settlementMagnitudeCents,
        recurringCents: settlementMagnitudeCents,
        deductionsCents: settlementMagnitudeCents,
        codCollectedCents: settlementMagnitudeCents,
        netPayCents: settlementCents,
        previousBalanceCents: settlementCents,
        closingBalanceCents: settlementCents,
        payoutCents: settlementMagnitudeCents,
      }),
      trips: z.array(
        z.object({
          loadId: z.string(),
          loadNumber: nullableString,
          origin: z.string(),
          destination: z.string(),
          pickupDate: nullableString,
          deliveryDate: nullableString,
          netCents: settlementMagnitudeCents,
        })
      ),
      tripRows: z.array(
        z.object({
          tripId: z.string(),
          tripNumber: z.string(),
          completedAt: z.string(),
          grossCents: settlementMagnitudeCents,
          driverEarningCents: settlementMagnitudeCents,
          contributionCents: settlementCents,
          payBasisLabel: z.string(),
          pickupCount: z.number().int().nonnegative(),
          deliveryCount: z.number().int().nonnegative(),
          brokerCount: z.number().int().nonnegative(),
          loads: z.array(
            z.object({
              loadId: z.string(),
              loadNumber: nullableString,
              customerName: z.string(),
            })
          ),
        })
      ),
      deductions: z.array(
        z.object({
          label: z.string(),
          thisStatementCents: settlementMagnitudeCents,
          typeLabel: nullableString,
          date: nullableString,
          splitLabel: nullableString,
        })
      ),
      recurring: z.array(
        z.object({
          label: z.string(),
          appliedAmountCents: settlementMagnitudeCents,
          waived: z.boolean(),
          waivedReason: nullableString,
          decompositionLabel: z.string(),
        })
      ),
      codCollected: z.array(
        z.object({
          loadId: z.string(),
          loadNumber: nullableString,
          deliveryDate: nullableString,
          amountCents: settlementMagnitudeCents,
          policyLabel: z.string(),
        })
      ),
      codPolicyLabel: z.string(),
    })
    .nullable(),
});

export type LatestSettlementResponse = z.infer<
  typeof latestSettlementResponseSchema
>;
export type LatestSettlementStatement = NonNullable<
  LatestSettlementResponse['statement']
>;

/**
 * Office finance (Phase 7). Every cents field is `.int()` — a fractional value
 * crossing the wire means the server assembled money wrongly, and the schema
 * should reject it loudly rather than let a rounded number reach a screen.
 *
 * `paidCents` is nullable and null means UNKNOWN, never 0 (mirrors
 * `Financials.paidAmountCents`). Screens must render it as "—", not "$0.00".
 */

export * from './finance-schemas';
