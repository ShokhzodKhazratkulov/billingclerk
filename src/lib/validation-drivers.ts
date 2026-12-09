import { z } from "zod";
import { parseDateDayStrict } from "./date-utils";

/**
 * Nullable/clearable date-day input shared by driver, load, and document
 * profiles. A caller-supplied non-empty value must parse; otherwise a malformed
 * pickup day can be stored as absent and make the load disappear from the week
 * board. Omission/null/empty remain the explicit untouched/clear states.
 */
export const dateStringOrEmpty = z
  .string()
  .max(40)
  .optional()
  .nullable()
  .refine(
    (value) =>
      value === undefined ||
      value === null ||
      value === "" ||
      parseDateDayStrict(value) != null,
    { message: "must be a real YYYY-MM-DD date" }
  );

/** Driver create/update trust boundary. Equipment is linked by canonical id. */
export const driverCreateSchema = z.object({
  name: z.string().min(1, "name is required").max(200),
  phone: z.string().max(40).optional().nullable(),
  email: z.string().email().optional().nullable().or(z.literal("")),
  licenseNumber: z.string().max(80).optional().nullable(),
  // Legacy fields are server-derived compatibility mirrors, never a second
  // operator-editable equipment source.
  truckNumber: z.never({ error: "Select a truck on the driver profile" }).optional(),
  trailerType: z.never({ error: "Select a trailer on the driver profile" }).optional(),
  unitCount: z.never({ error: "Trailer capacity comes from the linked trailer" }).optional(),
  truckId: z.string().trim().max(60).optional().nullable(),
  trailerId: z.string().trim().max(60).optional().nullable(),
  type: z.enum(["Company Driver", "Owner Operator", "Lease Driver"]).optional(),
  marginPercent: z.coerce.number().min(0).max(100).optional(),
  // Blank/zero means no weekly target, never a real zero-car capacity.
  weeklyCarCapacity: z.preprocess(
    (value) =>
      value === "" ||
      value === null ||
      value === undefined ||
      Number(value) === 0
        ? null
        : value,
    z.coerce.number().int().positive().max(1_000).nullable()
  ).optional(),
  status: z.enum(["Active", "Inactive"]).optional(),
  address: z.string().max(300).optional().nullable(),
  notes: z.string().max(2000).optional().nullable(),
  // Legacy field. The generated client stopped selecting it in release 1
  // (PR #435, @ignore); the column itself was dropped from the DB in release 2,
  // migration 20260829160000. The CDL expiry is read from the driver's CDL
  // compliance document, never written through this route. With the column
  // gone this refusal is MORE necessary, not less — a
  // stale client sending it must get an explanatory 400, not a silently
  // ignored/failing write. The exact z.never() pattern
  // truckNumber/trailerType/unitCount already use above.
  licenseExpiration: z.never({ error: "License expiry now lives on the driver's CDL compliance document" }).optional(),
  hireDate: dateStringOrEmpty,
  operableOnly: z.boolean().optional(),
  /** Wave D ACC-9′: new fuel purchases naming this driver default to chargeback. */
  fuelChargebackDefault: z.boolean().optional(),
});

export const driverUpdateSchema = driverCreateSchema.partial().extend({
  id: z.string().min(1, "id is required"),
});
