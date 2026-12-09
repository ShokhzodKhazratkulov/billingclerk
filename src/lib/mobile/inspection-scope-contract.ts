/**
 * Native inspection-token mint contract.
 *
 * ZERO-SERVER-IMPORT MODULE. The Expo client will import this contract through
 * `@billingclerk/shared`; authorization and database reads live in the route.
 * Direct work keeps the legacy load/phase/vehicle shape. Trip work must name
 * its complete execution scope so the server never guesses an active Trip from
 * a load id that can move between execution owners.
 */
import { z } from "zod";
import { INSPECTION_PHASES } from "../inspection-shared";

const entityIdSchema = z.string().trim().min(1).max(191);

export const mobileInspectionCreateSchema = z
  .object({
    loadId: entityIdSchema,
    vehicleId: entityIdSchema.optional(),
    phase: z.enum(INSPECTION_PHASES),
    tripScope: z
      .object({
        tripId: entityIdSchema,
        stopId: entityIdSchema,
        movementId: entityIdSchema,
      })
      .strict()
      .optional(),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.tripScope && !value.vehicleId) {
      context.addIssue({
        code: "custom",
        path: ["vehicleId"],
        message: "vehicleId is required for Trip inspection capture",
      });
    }
  });

export type MobileInspectionCreateInput = z.infer<
  typeof mobileInspectionCreateSchema
>;
