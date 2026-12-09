import { z } from "zod";
import { LEAD_DAY_OPTIONS, NOTIFICATION_CHANNELS, NOTIFICATION_KINDS } from "./vocabulary";

const leadDays = z.number().int().refine((v) => (LEAD_DAY_OPTIONS as readonly number[]).includes(v), { message: "leadDays must be one of 60, 30, 14, 7, 0" });
export const ruleSchema = z.object({ kind: z.enum(NOTIFICATION_KINDS), channel: z.enum(NOTIFICATION_CHANNELS), leadDays, enabled: z.boolean() }).strict();
/** PATCH /api/notifications/rules — only the rows the operator changed. */
export const rulesPatchSchema = z.object({ rules: z.array(ruleSchema).min(1).max(30) }).strict();
export type RulesPatchInput = z.infer<typeof rulesPatchSchema>;
export type RuleInput = z.infer<typeof ruleSchema>;
