/**
 * The wire boundary for preventive-maintenance schedules (FLT-4′). `.strict()`
 * throughout; the derived due state is never a wire field. ZERO-SERVER-IMPORT.
 */
import { z } from "zod";
import { parseDateDayStrict } from "@/lib/date-utils";
import { isServiceKey } from "./service-catalog";
import { MAX_INTERVAL_DAYS, MAX_INTERVAL_MILES, MAX_ODOMETER_MILES, SCHEDULE_STATES, SCHEDULE_TEXT_LIMITS } from "./vocabulary";

const id = z.string().min(1).max(100);
const dayString = z.string().refine((v) => parseDateDayStrict(v) !== null, { message: "Use YYYY-MM-DD" });
const optionalText = (max: number) =>
  z.string().trim().max(max).nullable().optional().transform((v) => (v === "" ? null : v ?? null));
const intervalMiles = z.number().int().min(1).max(MAX_INTERVAL_MILES).nullable().optional();
const intervalDays = z.number().int().min(1).max(MAX_INTERVAL_DAYS).nullable().optional();
const odometer = z.number().int().min(0).max(MAX_ODOMETER_MILES).nullable().optional();

const shape = {
  serviceKey: z.string().max(60).refine(isServiceKey, { message: "Unknown service" }),
  label: optionalText(SCHEDULE_TEXT_LIMITS.label),
  intervalMiles,
  intervalDays,
  lastServiceOn: dayString.nullable().optional(),
  lastServiceOdometer: odometer,
  notes: optionalText(SCHEDULE_TEXT_LIMITS.notes),
};
const atLeastOneInterval = (v: { intervalMiles?: number | null; intervalDays?: number | null }) =>
  (v.intervalMiles ?? null) !== null || (v.intervalDays ?? null) !== null;

export const scheduleCreateSchema = z.object({ ...shape, truckId: id.nullable().optional(), trailerId: id.nullable().optional() }).strict()
  .refine((v) => Boolean(v.truckId) !== Boolean(v.trailerId), { message: "A schedule is for exactly one unit", path: ["truckId"] })
  .refine(atLeastOneInterval, { message: "Set an interval in miles, days, or both", path: ["intervalMiles"] });

export const scheduleUpdateSchema = z.object({ ...shape, active: z.boolean() }).partial().strict()
  .refine((v) => Object.keys(v).length > 0, { message: "Nothing to update" });

/** POST …/service — "Mark serviced": a day and, when the unit has one, the odometer. */
export const scheduleServiceSchema = z.object({ servicedOn: dayString, odometer }).strict();

export const scheduleListQuerySchema = z.object({
  truckId: id.optional(),
  trailerId: id.optional(),
  state: z.enum(SCHEDULE_STATES).optional(),
  includeInactive: z.enum(["1", "0"]).optional().transform((v) => v === "1"),
}).strict();

export type ScheduleCreateInput = z.infer<typeof scheduleCreateSchema>;
export type ScheduleUpdateInput = z.infer<typeof scheduleUpdateSchema>;
export type ScheduleServiceInput = z.infer<typeof scheduleServiceSchema>;
export type ScheduleListQuery = z.infer<typeof scheduleListQuerySchema>;
export type ScheduleCreateBody = z.input<typeof scheduleCreateSchema>;
export type ScheduleUpdateBody = z.input<typeof scheduleUpdateSchema>;
