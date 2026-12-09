/** Shared, server-free PTI scheduling and evidence vocabulary. */
import { z } from "zod";
import { addDaysUTC, dayNumberUTC, toDayStringInTimeZone, toDayStringUTC } from "./date-utils";

export const ptiPolicySchema = z.object({
  requirement: z.enum(["optional", "required"]),
  frequency: z.enum(["daily", "every2days", "weekly"]),
  timeZone: z.string().min(1).max(100).refine((zone) => {
    try { toDayStringInTimeZone(new Date(0), zone); return true; } catch { return false; }
  }, "Choose a recognized IANA timezone"),
  weekStartsOn: z.number().int().min(0).max(6),
  effectiveDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((day) => {
    const date = new Date(`${day}T00:00:00.000Z`);
    return Number.isFinite(date.getTime()) && toDayStringUTC(date) === day;
  }, "Choose a real calendar date"),
  beforeLoading: z.boolean(),
  afterUnloading: z.boolean(),
  version: z.number().int().positive(),
}).strict();

export type PtiPolicy = z.infer<typeof ptiPolicySchema>;
export const DEFAULT_PTI_POLICY: PtiPolicy = {
  requirement: "optional", frequency: "daily", timeZone: "UTC", weekStartsOn: 1,
  effectiveDate: "2026-09-11", beforeLoading: false, afterUnloading: false, version: 1,
};
export const PTI_REPORT_PURPOSES = ["routine", "newDefect", "changedRig", "afterRepair", "beforeLoading", "afterUnloading"] as const;
export type PtiReportPurpose = (typeof PTI_REPORT_PURPOSES)[number];
export const ptiReportContextSchema = z.object({
  purpose: z.enum(PTI_REPORT_PURPOSES),
  operation: z.object({ kind: z.enum(["load", "tripStop"]), id: z.string().min(1).max(120) }).strict().optional(),
}).strict().refine((context) => !["beforeLoading", "afterUnloading"].includes(context.purpose) || Boolean(context.operation), "Choose the loading or unloading operation");
export type PtiReportContext = z.infer<typeof ptiReportContextSchema>;

export interface PtiOccurrenceView {
  occurrenceKey: string;
  periodStart: string;
  periodEnd: string;
  required: boolean;
  inspectionId: string | null;
  completedAt: string | null;
  locationRequired: boolean;
}

/** Calendar periods remain fixed when the phone crosses a timezone or DST. */
export function ptiPolicyPeriod(policy: PtiPolicy, at: Date): { day: string; start: string; end: string } {
  const day = toDayStringInTimeZone(at, policy.timeZone);
  const date = new Date(`${day}T00:00:00.000Z`);
  let start = date;
  let length = 1;
  if (policy.frequency === "every2days") {
    length = 2;
    const difference = dayNumberUTC(date) - dayNumberUTC(new Date(`${policy.effectiveDate}T00:00:00.000Z`));
    start = addDaysUTC(date, -((difference % 2 + 2) % 2));
  } else if (policy.frequency === "weekly") {
    length = 7;
    start = addDaysUTC(date, -((date.getUTCDay() - policy.weekStartsOn + 7) % 7));
  }
  return { day, start: toDayStringUTC(start), end: toDayStringUTC(addDaysUTC(start, length)) };
}

export const PTI_LOCATION_MAX_AGE_MS = 120_000;
export const PTI_LOCATION_MAX_ACCURACY_METERS = 100;
export const ptiLocationEvidenceSchema = z.object({
  status: z.enum(["captured", "denied", "unavailable", "inaccurate", "timeout"]),
  capturedAt: z.string().datetime().nullable(),
  accuracy: z.number().finite().min(0).nullable(),
}).strict();
export type PtiLocationEvidence = z.infer<typeof ptiLocationEvidenceSchema>;

export function ptiLocationQualifies(input: {
  lat: number | null; lng: number | null; signedAt: Date; receivedAt: Date;
  evidence: PtiLocationEvidence | null;
}): boolean {
  const evidence = input.evidence;
  if (!evidence || evidence.status !== "captured" || evidence.capturedAt === null || evidence.accuracy === null) return false;
  const fixAt = Date.parse(evidence.capturedAt);
  return input.lat !== null && input.lng !== null && Number.isFinite(input.lat) && Number.isFinite(input.lng)
    && Math.abs(input.lat) <= 90 && Math.abs(input.lng) <= 180
    && evidence.accuracy >= 0 && evidence.accuracy <= PTI_LOCATION_MAX_ACCURACY_METERS
    && Math.abs(fixAt - input.signedAt.getTime()) <= PTI_LOCATION_MAX_AGE_MS
    && input.signedAt.getTime() <= input.receivedAt.getTime() + PTI_LOCATION_MAX_AGE_MS;
}
