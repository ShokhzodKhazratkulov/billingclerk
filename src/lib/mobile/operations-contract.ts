import { z } from "zod";

export const DRIVER_AVAILABILITY_STATUSES = [
  "Available",
  "OnLoad",
  "OffDuty",
] as const;

export const OPERATIONS_EXCEPTION_CATEGORIES = [
  "Access",
  "Delay",
  "Mechanical",
  "Paperwork",
  "Safety",
  "Vehicle",
  "Other",
] as const;

export const OPERATIONS_EXCEPTION_SEVERITIES = [
  "Low",
  "Medium",
  "High",
  "Critical",
] as const;

/**
 * Exceptions that are about ONE assigned vehicle rather than the whole load.
 *
 * Only codes whose behaviour ships in the same change belong here. A code the
 * product draws but nothing acts on is the same half-feature as a guard with no
 * path through it.
 */
export const VEHICLE_EXCEPTION_CODES = ["VehicleMissing"] as const;

export type VehicleExceptionCode = (typeof VEHICLE_EXCEPTION_CODES)[number];

/**
 * Category and severity are DERIVED from the code, never accepted from the
 * client. A driver reporting a car that is not at the facility must not be able
 * to file it as a Low-severity Paperwork note.
 */
export const VEHICLE_EXCEPTION_CLASSIFICATION: Record<
  VehicleExceptionCode,
  { category: (typeof OPERATIONS_EXCEPTION_CATEGORIES)[number]; severity: "High" }
> = {
  VehicleMissing: { category: "Vehicle", severity: "High" },
};

const requestId = z
  .string()
  .min(8)
  .max(120)
  .regex(/^[A-Za-z0-9._:-]+$/, "requestId contains unsupported characters");

export const operationsMessageInputSchema = z
  .object({
    requestId,
    driverId: z.string().trim().min(1).max(100).optional(),
    loadId: z.string().trim().min(1).max(100).optional(),
    body: z.string().trim().min(1).max(2_000),
  })
  .strict();

export const driverAvailabilityInputSchema = z
  .object({
    driverId: z.string().trim().min(1).max(100).optional(),
    status: z.enum(DRIVER_AVAILABILITY_STATUSES),
    note: z.string().trim().max(300).nullable().optional(),
  })
  .strict();

/** A vehicle-scoped report. `.strict()` on both members keeps the union
 *  unambiguous: this shape carries a code and a vehicle, the other carries a
 *  category and a severity, and neither accepts the other's keys. */
const vehicleExceptionCreateSchema = z
  .object({
    requestId,
    loadId: z.string().trim().min(1).max(100),
    vehicleId: z.string().trim().min(1).max(100),
    code: z.enum(VEHICLE_EXCEPTION_CODES),
    summary: z.string().trim().min(3).max(500),
  })
  .strict();

const loadExceptionCreateSchema = z
  .object({
    requestId,
    loadId: z.string().trim().min(1).max(100),
    category: z.enum(OPERATIONS_EXCEPTION_CATEGORIES),
    severity: z.enum(OPERATIONS_EXCEPTION_SEVERITIES),
    summary: z.string().trim().min(3).max(500),
  })
  .strict();

export const operationsExceptionCreateSchema = z.union([
  vehicleExceptionCreateSchema,
  loadExceptionCreateSchema,
]);

export const operationsExceptionUpdateSchema = z.discriminatedUnion("action", [
  z
    .object({
      exceptionId: z.string().trim().min(1).max(100),
      action: z.enum(["acknowledge", "resolve"]),
    })
    .strict(),
  // A waiver releases a custody obligation, so the reason is part of the
  // command rather than something the office can be asked for afterwards.
  z
    .object({
      exceptionId: z.string().trim().min(1).max(100),
      action: z.literal("waive"),
      reason: z.string().trim().min(3).max(500),
    })
    .strict(),
  // And the way back. A release with no undo is a one-way door on a car that
  // may simply have been in the wrong row: when it turns up, the load has to be
  // able to owe evidence for it again.
  z
    .object({
      exceptionId: z.string().trim().min(1).max(100),
      action: z.literal("restore"),
      reason: z.string().trim().min(3).max(500),
    })
    .strict(),
]);

export const locationShareCommandSchema = z.discriminatedUnion("command", [
  z
    .object({
      command: z.literal("start"),
      loadId: z.string().trim().min(1).max(100),
    })
    .strict(),
  z
    .object({
      command: z.literal("checkin"),
      loadId: z.string().trim().min(1).max(100),
      lat: z.number().min(-90).max(90),
      lng: z.number().min(-180).max(180),
      accuracy: z.number().min(0).max(10_000).nullable().optional(),
    })
    .strict(),
  z
    .object({
      command: z.literal("stop"),
      loadId: z.string().trim().min(1).max(100),
    })
    .strict(),
]);

const mobileDeviceRegistrationSequenceSchema = z.number().int().positive().max(2_147_483_647);

export const mobileDeviceInputSchema = z
  .object({
    installationId: z.string().trim().min(8).max(160),
    expoPushToken: z
      .string()
      .trim()
      .max(300)
      .regex(
        /^(ExponentPushToken|ExpoPushToken)\[[^\]]+\]$/,
        "Invalid Expo push token"
      )
      .nullable(),
    appVersion: z.string().trim().min(1).max(40).nullable(),
    platform: z.enum(["ios", "android"]),
    registrationSequence: mobileDeviceRegistrationSequenceSchema.optional(),
  })
  .strict();

export const mobileDeviceRevokeInputSchema = z
  .object({
    installationId: z.string().trim().min(8).max(160),
    platform: z.enum(["ios", "android"]).optional(),
    registrationSequence: mobileDeviceRegistrationSequenceSchema.optional(),
  })
  .strict()
  .refine((input) => input.registrationSequence === undefined || input.platform !== undefined, {
    path: ["platform"],
    message: "Platform is required for a sequenced device revocation",
  });

export type OperationsMessageInput = z.infer<typeof operationsMessageInputSchema>;
export type DriverAvailabilityInput = z.infer<
  typeof driverAvailabilityInputSchema
>;
export type OperationsExceptionCreateInput = z.infer<
  typeof operationsExceptionCreateSchema
>;
export type OperationsExceptionUpdateInput = z.infer<
  typeof operationsExceptionUpdateSchema
>;
export type LocationShareCommand = z.infer<typeof locationShareCommandSchema>;
export type MobileDeviceInput = z.infer<typeof mobileDeviceInputSchema>;
export type MobileDeviceRevokeInput = z.infer<
  typeof mobileDeviceRevokeInputSchema
>;
