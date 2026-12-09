import { z } from "zod";
import { MAX_ORDER_VEHICLES, duplicateVinPositions, type VehicleDetailInput } from "@/lib/p6/vehicle-contract";

function uniqueVins(vehicles: readonly VehicleDetailInput[], ctx: z.RefinementCtx) {
  for (const index of duplicateVinPositions(vehicles)) {
    ctx.addIssue({ code: "custom", path: [index, "rawVin"], message: "This VIN is repeated in the order. Enter each vehicle once." });
  }
}

export const vehicleDetailInputSchema = z.object({
  id: z.string().min(1).max(100).optional(),
  vehicleInfo: z.string().max(300).optional().nullable(),
  rawVin: z.string().max(40).optional().nullable(),
  vin: z.string().max(40).optional().nullable(),
  vehicleType: z.string().max(120).optional().nullable(),
  vehicleColor: z.string().max(80).optional().nullable(),
  vehicleWeight: z.string().max(80).optional().nullable(),
  vehicleDimensions: z.string().max(120).optional().nullable(),
  vehicleLotNumber: z.string().max(120).optional().nullable(),
});

export const vehicleDetailCollectionSchema = z.array(vehicleDetailInputSchema)
  .max(MAX_ORDER_VEHICLES).superRefine(uniqueVins);

export const vehicleCountInput = z.preprocess(
  (value) => (value === "" || value === null || value === undefined ? undefined : value),
  z.coerce.number().int().min(1).max(MAX_ORDER_VEHICLES).optional()
);

const vehicleFormItemSchema = z.object({
  vehicleInfo: z.string().max(300).optional().default(""),
  // Match the wire's raw-evidence contract. Canonicalization separately accepts
  // only a clean 17-character VIN; the review form must not hard-block OCR text
  // that the server deliberately preserves with needsReview=true.
  rawVin: z.string().trim().max(40).optional().default(""),
  vehicleType: z.string().max(120).optional().default(""),
  vehicleColor: z.string().max(80).optional().default(""),
  vehicleWeight: z.string().max(80).optional().default(""),
  vehicleDimensions: z.string().max(120).optional().default(""),
  vehicleLotNumber: z.string().max(120).optional().default(""),
});

export const vehicleFormCollectionSchema = z.array(vehicleFormItemSchema)
  .min(1).max(MAX_ORDER_VEHICLES).default([{
    vehicleInfo: "", rawVin: "", vehicleType: "", vehicleColor: "",
    vehicleWeight: "", vehicleDimensions: "", vehicleLotNumber: "",
  }]).superRefine(uniqueVins);

export const vehicleCollectionUpdateSchema = z.object({
  loadId: z.string().min(1).max(80),
  expectedOrderUpdatedAt: z.string().datetime(),
  reason: z.string().trim().min(3).max(500).optional().nullable(),
  vehicles: z.array(vehicleDetailInputSchema).min(1).max(MAX_ORDER_VEHICLES).superRefine(uniqueVins),
});

const allocationCentsSchema = z.object({
  allocatedGrossCents: z.number().int().nonnegative(),
  driverPayCents: z.number().int().nonnegative(),
});

export const orderSplitSchema = z.object({
  sourceLoadId: z.string().min(1).max(80),
  selectedVehicleIds: z.array(z.string().min(1).max(100)).min(1).max(MAX_ORDER_VEHICLES)
    .refine((ids) => new Set(ids).size === ids.length, "vehicle ids must be unique"),
  newDriverId: z.string().min(1).max(80),
  expectedOrderUpdatedAt: z.string().datetime(),
  sourceAllocation: allocationCentsSchema,
  newAllocation: allocationCentsSchema,
});
