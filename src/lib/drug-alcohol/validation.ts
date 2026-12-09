/**
 * The wire boundary for the drug & alcohol register (SAF-7). `.strict()`
 * throughout: voidedAt, createdByEmail and the org id are unknown keys and
 * 400 (C-2). No money anywhere in this register. ZERO-SERVER-IMPORT.
 */
import { z } from "zod";
import { parseDateDayStrict } from "@/lib/date-utils";
import { DA_RESULTS, DA_SUBSTANCES, DA_TEST_TYPES, DA_TEXT_LIMITS } from "./vocabulary";

const id = z.string().min(1).max(100);
const dayString = z.string().refine((v) => parseDateDayStrict(v) !== null, { message: "Use YYYY-MM-DD" });
const optionalText = (max: number) =>
  z.string().trim().max(max).nullable().optional().transform((v) => (v === "" ? null : v ?? null));
const notAfter = (a: string | null | undefined, b: string | null | undefined) => !a || !b || a <= b;

const testShape = {
  driverId: z.string().min(1, "Select a driver.").max(100),
  testType: z.enum(DA_TEST_TYPES),
  substance: z.enum(DA_SUBSTANCES).default("Both"),
  orderedOn: dayString,
  collectedOn: dayString.nullable().optional(),
  result: z.enum(DA_RESULTS).default("Pending"),
  resultOn: dayString.nullable().optional(),
  accidentId: id.nullable().optional(),
  ccfNumber: optionalText(DA_TEXT_LIMITS.ccfNumber),
  collectionSite: optionalText(DA_TEXT_LIMITS.collectionSite),
  mroName: optionalText(DA_TEXT_LIMITS.mroName),
  notes: optionalText(DA_TEXT_LIMITS.notes),
};

/** Pending ⇔ no result date (DrugAlcoholTest_result_date_check); dates in order. */
function testRefinements<T extends { orderedOn?: string; collectedOn?: string | null; result?: string; resultOn?: string | null }>(schema: z.ZodType<T>) {
  return schema
    .refine((v) => notAfter(v.orderedOn, v.collectedOn), { message: "collectedOn cannot be before orderedOn", path: ["collectedOn"] })
    .refine((v) => notAfter(v.orderedOn, v.resultOn), { message: "resultOn cannot be before orderedOn", path: ["resultOn"] })
    .refine((v) => notAfter(v.collectedOn, v.resultOn), { message: "resultOn cannot be before collectedOn", path: ["resultOn"] });
}

export const daTestCreateSchema = testRefinements(z.object(testShape).strict())
  .refine((v) => (v.result === "Pending") === (v.resultOn === null || v.resultOn === undefined), { message: "A result needs its date; a pending test has none", path: ["resultOn"] });
export const daTestUpdateSchema = testRefinements(
  z.object({ ...testShape, substance: z.enum(DA_SUBSTANCES), result: z.enum(DA_RESULTS) }).partial().strict()
    .refine((v) => Object.keys(v).length > 0, { message: "Nothing to update" })
);
export const daVoidSchema = z.object({ reason: z.string().trim().min(1).max(DA_TEXT_LIMITS.voidReason) }).strict();

export const daTestListQuerySchema = z.object({
  driverId: id.optional(),
  testType: z.enum(DA_TEST_TYPES).optional(),
  result: z.enum(DA_RESULTS).optional(),
  from: dayString.optional(),
  to: dayString.optional(),
  includeVoided: z.enum(["1", "0"]).optional().transform((v) => v === "1"),
  take: z.coerce.number().int().min(1).max(500).default(200),
  cursor: id.optional(),
}).strict();

const membershipShape = {
  driverId: id,
  consortiumName: z.string().trim().min(1).max(DA_TEXT_LIMITS.consortiumName),
  enrolledOn: dayString,
  notes: optionalText(DA_TEXT_LIMITS.notes),
};
export const daEnrollSchema = z.object(membershipShape).strict();
export const daMembershipUpdateSchema = z.object({
  consortiumName: membershipShape.consortiumName,
  enrolledOn: dayString,
  notes: membershipShape.notes,
  removedOn: dayString.nullable(),
  removalReason: optionalText(DA_TEXT_LIMITS.removalReason),
}).partial().strict().refine((v) => Object.keys(v).length > 0, { message: "Nothing to update" });
export const daPoolListQuerySchema = z.object({ includeRemoved: z.enum(["1", "0"]).optional().transform((v) => v === "1") }).strict();

export type DaTestCreateInput = z.infer<typeof daTestCreateSchema>;
export type DaTestCreateBody = z.input<typeof daTestCreateSchema>;
export type DaTestUpdateInput = z.infer<typeof daTestUpdateSchema>;
export type DaTestUpdateBody = z.input<typeof daTestUpdateSchema>;
export type DaTestListQuery = z.infer<typeof daTestListQuerySchema>;
export type DaEnrollInput = z.infer<typeof daEnrollSchema>;
export type DaMembershipUpdateInput = z.infer<typeof daMembershipUpdateSchema>;
export type DaMembershipUpdateBody = z.input<typeof daMembershipUpdateSchema>;
