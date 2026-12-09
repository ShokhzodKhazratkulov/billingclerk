/**
 * The RecurringDeduction cost-center categories (P2-3, financial-architecture-audit
 * §P2) — the SINGLE authority for the category set, mirroring invoice-status.ts.
 * Both the API route (server, zod validation) and the deduction-manager UI (client)
 * import this rather than re-declaring the array/guard locally.
 *
 * This lives in its OWN module with ZERO imports on purpose (C-8, the client/server
 * bundle-boundary class): a "use client" component importing a module that
 * transitively pulls in db/with-org/qbo breaks the build with "Can't resolve
 * 'dns'/'fs'". Having no imports at all makes this file client-safe by construction,
 * so the deduction-manager Select can import the option list directly.
 *
 * House style (schema.prisma:311): comment-documented String union, NO Prisma enum
 * — the const array below IS the source of truth for the schema comment on
 * RecurringDeduction.category and the zod z.enum in validation.ts.
 */
export const DEDUCTION_CATEGORIES = [
  "Insurance",
  "ELD",
  "Parking",
  "TruckCharge",
  "Admin",
  "Other",
] as const;

export type DeductionCategory = (typeof DEDUCTION_CATEGORIES)[number];

/** Type guard: is `v` one of the known deduction categories? Narrows unknown → the
 *  union, so a value read off the wire / DB can be validated before use. A null,
 *  undefined, empty string, or any off-list value returns false (uncategorized). */
export function isDeductionCategory(v: unknown): v is DeductionCategory {
  return typeof v === "string" && (DEDUCTION_CATEGORIES as readonly string[]).includes(v);
}
