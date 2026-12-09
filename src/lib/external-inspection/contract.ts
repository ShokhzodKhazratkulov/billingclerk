/** ZERO server imports: one wire contract for carrier settings, server and native. */
import { z } from "zod";
import { INSPECTION_PROVIDER_IDS } from "./providers";

export const inspectionProviderIdSchema = z.enum(INSPECTION_PROVIDER_IDS);
export const externalInspectionPolicySchema = z.object({
  mode: z.literal("external"),
  version: z.literal(1),
  providerId: inspectionProviderIdSchema,
  requiredPhases: z.tuple([z.literal("Pickup"), z.literal("Delivery")]),
  externalReference: z.string().trim().max(191).nullable(),
  source: z.enum(["customer", "load"]),
  resolvedAt: z.string().datetime(),
}).strict();
export type ExternalInspectionPolicy = z.infer<typeof externalInspectionPolicySchema>;

export function parseExternalInspectionPolicy(value: unknown): ExternalInspectionPolicy | null {
  const result = externalInspectionPolicySchema.safeParse(value);
  return result.success ? result.data : null;
}

export const externalInspectionLocationSchema = z.object({
  status: z.enum(["captured", "denied", "unavailable"]),
  lat: z.number().min(-90).max(90).nullable(),
  lng: z.number().min(-180).max(180).nullable(),
  accuracyM: z.number().nonnegative().nullable(),
  fixedAt: z.string().datetime().nullable(),
}).strict().superRefine((location, ctx) => {
  if (location.status === "captured" &&
      (location.lat === null || location.lng === null || location.fixedAt === null)) {
    ctx.addIssue({ code: "custom", message: "A captured location needs coordinates and fix time." });
  }
  if (location.status !== "captured" &&
      [location.lat, location.lng, location.accuracyM, location.fixedAt].some((value) => value !== null)) {
    ctx.addIssue({ code: "custom", message: "Unavailable location cannot claim coordinates." });
  }
});
export type ExternalInspectionLocation = z.infer<typeof externalInspectionLocationSchema>;

export const externalInspectionResponseSchema = z.enum(["submitted", "not_yet", "could_not"]);
export type ExternalInspectionResponse = z.infer<typeof externalInspectionResponseSchema>;
export const externalInspectionVehicleIdentitySchema = z.object({ id: z.string().min(1).max(191), vin: z.string().max(100).nullable() }).strict();
export type ExternalInspectionVehicleIdentity = z.infer<typeof externalInspectionVehicleIdentitySchema>;
export const externalInspectionAttestationInputSchema = z.object({
  requestId: z.string().min(8).max(120).regex(/^[A-Za-z0-9._:-]+$/),
  loadId: z.string().min(1).max(191),
  providerId: inspectionProviderIdSchema,
  policyVersion: z.literal(1),
  response: externalInspectionResponseSchema,
  reason: z.string().trim().max(1000).nullable(),
  occurredAt: z.string().datetime(),
  location: externalInspectionLocationSchema,
  /** Snapshot the actual vehicles the driver answered for; never expand an old Yes. */
  vehicleIds: z.array(z.string().min(1).max(191)).max(100),
  vehicleIdentities: z.array(externalInspectionVehicleIdentitySchema).max(100),
}).strict().superRefine((value, ctx) => {
  if (value.response === "could_not" && !value.reason) {
    ctx.addIssue({ code: "custom", path: ["reason"], message: "Tell dispatch what prevented the inspection." });
  }
  if (new Set(value.vehicleIds).size !== value.vehicleIds.length) {
    ctx.addIssue({ code: "custom", path: ["vehicleIds"], message: "Vehicle identities must be unique." });
  }
});
export type ExternalInspectionAttestationInput = z.infer<typeof externalInspectionAttestationInputSchema>;

export const externalInspectionReceiptSchema = z.object({
  id: z.string(), response: externalInspectionResponseSchema,
  receivedAt: z.string().datetime(), replayed: z.boolean(),
});
export type ExternalInspectionReceipt = z.infer<typeof externalInspectionReceiptSchema>;

export const externalInspectionTaskSchema = z.object({
  loadId: z.string(), loadNumber: z.string().nullable(), customerName: z.string(),
  driverName: z.string().nullable(), deliveredAt: z.string().nullable(),
  policy: externalInspectionPolicySchema, vehicleIds: z.array(z.string()),
  vehicleIdentities: z.array(externalInspectionVehicleIdentitySchema),
  documentVehicleIds: z.array(z.string()),
  documentVehicleIdentities: z.array(externalInspectionVehicleIdentitySchema),
  vehicleCount: z.number().int().nonnegative(),
  latest: z.object({
    id: z.string(), response: externalInspectionResponseSchema, reason: z.string().nullable(),
    occurredAt: z.string(), receivedAt: z.string(),
  }).nullable(),
  documentStatus: z.enum(["awaiting", "received"]),
});
export type ExternalInspectionTask = z.infer<typeof externalInspectionTaskSchema>;
export const externalInspectionTasksSchema = z.object({ tasks: z.array(externalInspectionTaskSchema), nextCursor: z.string().nullable().default(null) });

export const externalInspectionPolicyInputSchema = z.discriminatedUnion("scope", [
  z.object({ scope: z.literal("customer"), customerId: z.string().min(1).max(191),
    providerId: inspectionProviderIdSchema.nullable() }).strict(),
  z.object({ scope: z.literal("load"), loadId: z.string().min(1).max(191),
    providerId: inspectionProviderIdSchema.nullable(),
    externalReference: z.string().trim().max(191).nullable(),
    reason: z.string().trim().min(1).max(1000),
  }).strict(),
]);
export type ExternalInspectionPolicyInput = z.infer<typeof externalInspectionPolicyInputSchema>;

export function sameVehicleScope(left: readonly string[], right: readonly string[]): boolean {
  const rightSorted = [...right].sort();
  return left.length === right.length && [...left].sort().every((id, index) => id === rightSorted[index]);
}
export function sameVehicleIdentities(left: readonly ExternalInspectionVehicleIdentity[], right: readonly ExternalInspectionVehicleIdentity[]): boolean {
  return left.length === right.length && new Set(left.map(({ id }) => id)).size === left.length &&
    new Set(right.map(({ id }) => id)).size === right.length &&
    left.every((vehicle) => right.some((other) => vehicle.id === other.id && vehicle.vin === other.vin));
}
