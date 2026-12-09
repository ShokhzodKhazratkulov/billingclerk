/**
 * The wire boundary for the fuel ledger. `.strict()` throughout; integer
 * thousandths of gallons and integer cents on the wire (a dollar string is
 * a 400, C-5). ZERO-SERVER-IMPORT.
 */
import { z } from "zod";
import { parseDateDayStrict } from "@/lib/date-utils";
import { isJurisdiction } from "./jurisdictions";
import {
  FUEL_IMPORT_DATE_FORMATS, FUEL_PRODUCTS, FUEL_TEXT_LIMITS, MAX_FUEL_ODOMETER, MAX_FUEL_TOTAL_CENTS, MAX_GALLONS_THOUSANDTHS, MAX_IMPORT_ROWS,
} from "./vocabulary";

const id = z.string().min(1).max(100);
const dayString = z.string().refine((v) => parseDateDayStrict(v) !== null, { message: "Use YYYY-MM-DD" });
const optionalText = (max: number) =>
  z.string().trim().max(max).nullable().optional().transform((v) => (v === "" ? null : v ?? null));
const jurisdiction = z.string().transform((v) => v.trim().toUpperCase()).refine(isJurisdiction, { message: "Use a two-letter state/province code" });
const gallons = z.number().int().min(1).max(MAX_GALLONS_THOUSANDTHS);
const cents = z.number().int().min(0).max(MAX_FUEL_TOTAL_CENTS);
const odometer = z.number().int().min(0).max(MAX_FUEL_ODOMETER).nullable().optional();

const shape = {
  truckId: id,
  driverId: id.nullable().optional(),
  purchasedOn: dayString,
  jurisdiction,
  productType: z.enum(FUEL_PRODUCTS).default("Diesel"),
  gallonsThousandths: gallons,
  totalCents: cents,
  odometer,
  vendorName: optionalText(FUEL_TEXT_LIMITS.vendorName),
  location: optionalText(FUEL_TEXT_LIMITS.location),
  cardRef: optionalText(FUEL_TEXT_LIMITS.cardRef),
  receiptRef: optionalText(FUEL_TEXT_LIMITS.receiptRef),
  notes: optionalText(FUEL_TEXT_LIMITS.notes),
  /** Deduct from the driver's next settlement (ACC-9′). Omitted = the
   *  driver's fuelChargebackDefault (write.ts resolves it; false with no driver). */
  chargeback: z.boolean().optional(),
};

/** .strict(): source, importBatchId, importFingerprint, voidedAt and the
 *  chargeback line pointer are UNKNOWN keys and 400 (C-2). */
export const fuelCreateSchema = z.object(shape).strict();
export const fuelUpdateSchema = z.object({ ...shape, productType: z.enum(FUEL_PRODUCTS), chargeback: z.boolean() }).partial().strict()
  .refine((v) => Object.keys(v).length > 0, { message: "Nothing to update" });

export const fuelListQuerySchema = z.object({
  truckId: id.optional(),
  driverId: id.optional(),
  jurisdiction: jurisdiction.optional(),
  from: dayString.optional(),
  to: dayString.optional(),
  includeVoided: z.enum(["1", "0"]).optional().transform((v) => v === "1"),
  take: z.coerce.number().int().min(1).max(500).default(200),
  cursor: id.optional(),
}).strict();

export const fuelSummaryQuerySchema = z.object({ months: z.coerce.number().int().min(1).max(36).default(12) }).strict();

/** POST /api/fuel/import — rows the browser mapped + previewed, re-validated here. */
export const fuelImportRowSchema = z.object({
  rowNumber: z.number().int().min(1),
  purchasedOn: dayString,
  gallonsThousandths: gallons,
  totalCents: cents.min(1),
  jurisdiction,
  unitNumber: z.string().trim().min(1).max(32),
  driverName: optionalText(120),
  vendorName: optionalText(FUEL_TEXT_LIMITS.vendorName),
  location: optionalText(FUEL_TEXT_LIMITS.location),
  odometer,
  cardRef: optionalText(FUEL_TEXT_LIMITS.cardRef),
  receiptRef: optionalText(FUEL_TEXT_LIMITS.receiptRef),
  productType: z.enum(FUEL_PRODUCTS),
}).strict();
export const fuelImportSchema = z.object({
  fileName: z.string().trim().min(1).max(FUEL_TEXT_LIMITS.fileName),
  dateFormat: z.enum(FUEL_IMPORT_DATE_FORMATS),
  rows: z.array(fuelImportRowSchema).min(1).max(MAX_IMPORT_ROWS),
}).strict();

export type FuelCreateInput = z.infer<typeof fuelCreateSchema>;
export type FuelCreateBody = z.input<typeof fuelCreateSchema>;
export type FuelUpdateInput = z.infer<typeof fuelUpdateSchema>;
export type FuelUpdateBody = z.input<typeof fuelUpdateSchema>;
export type FuelListQuery = z.infer<typeof fuelListQuerySchema>;
export type FuelImportInput = z.infer<typeof fuelImportSchema>;
/** Wire shape the client sends: jurisdiction is a plain string until the schema narrows it. */
export type FuelImportBody = z.input<typeof fuelImportSchema>;
export type FuelImportRowInput = z.infer<typeof fuelImportRowSchema>;
