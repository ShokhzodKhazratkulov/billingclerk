import { z } from "zod";
import { isJurisdiction } from "@/lib/fuel/jurisdictions";
import { IFTA_TEXT_LIMITS, MAX_QUARTER_MILES, QUARTER_PATTERN } from "./vocabulary";

const quarter = z.string().regex(QUARTER_PATTERN, "Use YYYY-Qn");
const jurisdiction = z.string().transform((v) => v.trim().toUpperCase()).refine(isJurisdiction, { message: "Use a two-letter state/province code" });

/** PUT /api/fleet/ifta/entries — one (truck, quarter, jurisdiction) → miles; an upsert. */
export const iftaEntryUpsertSchema = z.object({
  truckId: z.string().min(1).max(100),
  quarter,
  jurisdiction,
  totalMiles: z.number().int().min(0).max(MAX_QUARTER_MILES),
  source: z.string().trim().max(IFTA_TEXT_LIMITS.source).nullable().optional().transform((v) => (v === "" ? null : v ?? null)),
}).strict();
export const iftaQuarterQuerySchema = z.object({ quarter }).strict();
export const iftaEntryDeleteSchema = z.object({ id: z.string().min(1).max(100) }).strict();

export type IftaEntryUpsertInput = z.infer<typeof iftaEntryUpsertSchema>;
export type IftaEntryUpsertBody = z.input<typeof iftaEntryUpsertSchema>;
