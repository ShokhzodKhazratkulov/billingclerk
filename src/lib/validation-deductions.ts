/**
 * Phase S — deduction management request schemas, split out of
 * src/lib/validation.ts.
 *
 * WHY THIS FILE EXISTS: validation.ts is 906 lines against a 600-line ceiling
 * and is pinned at exactly its own count in scripts/check-loc.mjs, so it cannot
 * gain a line — and docs/ENGINEERING_STANDARDS.md's answer to that is "split the
 * file instead of growing it further". The deduction schemas are the most
 * self-contained block in there: four schemas, one shared vocabulary import, no
 * coupling to the load/settlement/inspection schemas around them.
 *
 * Every name here is RE-EXPORTED from validation.ts, which is the same thing
 * that file already does for ./p6/validation, ./compliance-validation and
 * ./settlement-validation. So `import { deductionPlanCreateSchema } from
 * "@/lib/validation"` keeps working unchanged — no call site moved.
 *
 * Money fields are INTEGER CENTS on the wire (not `dollarish`): these are config
 * amounts entered by an accountant, validated as int cents so a float or a
 * negative is a clean 400 before it ever reaches money.ts.
 */
import { z } from "zod";
import { DEDUCTION_CATEGORIES } from "./deduction-categories";

/** Create an amortized deduction plan (POST /api/deduction-plans). The server
 *  computes perInstallmentCents via money.splitCents — the client sends only the
 *  total + installment count. */
export const deductionPlanCreateSchema = z.object({
  driverId: z.string().min(1, "driverId is required"),
  description: z.string().min(1, "description is required").max(300),
  totalAmountCents: z.number().int("must be integer cents").positive("must be > 0"),
  installments: z.number().int("must be an integer").min(1, "must be at least 1").max(120),
});

/** Patch a deduction plan (PATCH /api/deduction-plans). Either cancel it
 *  (action:"cancel", allowed only while Active) or edit its description. No hard
 *  delete — a plan with drawn lines is history. */
export const deductionPlanUpdateSchema = z
  .object({
    id: z.string().min(1, "id is required"),
    action: z.literal("cancel").optional(),
    description: z.string().min(1).max(300).optional(),
  })
  .refine((v) => v.action !== undefined || v.description !== undefined, {
    message: "provide action:\"cancel\" or a description edit",
  });

/** Create a recurring per-statement deduction (POST /api/recurring-deductions).
 *  charge = flatCents + perMileCents × loaded miles; at least one component must
 *  be > 0 (a zero-zero recurring charge is meaningless). */
export const recurringDeductionCreateSchema = z
  .object({
    driverId: z.string().min(1, "driverId is required"),
    description: z.string().min(1, "description is required").max(300),
    flatCents: z.number().int("must be integer cents").nonnegative("cannot be negative"),
    perMileCents: z.number().int("must be integer cents").nonnegative("cannot be negative"),
    // P2-3: optional cost-center category (Insurance/ELD/Parking/TruckCharge/
    // Admin/Other). z.enum pins it to DEDUCTION_CATEGORIES — garbage is rejected,
    // not coerced. Nullable+optional: omitted or explicit null = uncategorized.
    category: z.enum(DEDUCTION_CATEGORIES).nullable().optional(),
  })
  .refine((v) => v.flatCents > 0 || v.perMileCents > 0, {
    message: "at least one of flatCents or perMileCents must be > 0",
    path: ["flatCents"],
  });

/** Patch a recurring deduction (PATCH /api/recurring-deductions): toggle active
 *  and/or edit description/amounts. When BOTH money fields are present they must
 *  not both be zero (same rule as create); a lone edit of one field is allowed. */
export const recurringDeductionUpdateSchema = z
  .object({
    id: z.string().min(1, "id is required"),
    active: z.boolean().optional(),
    description: z.string().min(1).max(300).optional(),
    flatCents: z.number().int("must be integer cents").nonnegative().optional(),
    perMileCents: z.number().int("must be integer cents").nonnegative().optional(),
    // P2-3: edit the cost-center category. Nullable so the caller can clear it
    // back to uncategorized (explicit null), optional so omitting it leaves it
    // untouched — the route distinguishes the two via `!== undefined`.
    category: z.enum(DEDUCTION_CATEGORIES).nullable().optional(),
  })
  .refine(
    (v) =>
      v.active !== undefined ||
      v.description !== undefined ||
      v.flatCents !== undefined ||
      v.perMileCents !== undefined ||
      v.category !== undefined,
    { message: "no fields to update" }
  )
  .refine((v) => !(v.flatCents === 0 && v.perMileCents === 0), {
    message: "flatCents and perMileCents cannot both be zero",
    path: ["flatCents"],
  });
