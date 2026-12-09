/**
 * THE notification vocabulary (FND-2, Wave D): the three rule kinds, the two
 * channels, the lead-day options and the DEFAULT set — declared ONCE and
 * mirrored by the CHECKs in prisma/migrations/20260907170000_notification_
 * rules (lockstep-asserted by notifications-lockstep.test.ts, C-24).
 * ZERO-SERVER-IMPORT: imports nothing.
 */
export const NOTIFICATION_KINDS = ["compliance-expiring", "maintenance-due", "insurance-expiring"] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];
export const NOTIFICATION_KIND_LABELS: Readonly<Record<NotificationKind, string>> = {
  "compliance-expiring": "Compliance documents expiring",
  "maintenance-due": "Preventive maintenance due",
  "insurance-expiring": "Insurance policies expiring",
};
export const NOTIFICATION_CHANNELS = ["in-app", "email"] as const;
export type NotificationChannel = (typeof NOTIFICATION_CHANNELS)[number];
export const NOTIFICATION_CHANNEL_LABELS: Readonly<Record<NotificationChannel, string>> = { "in-app": "In the app", email: "Email" };

/** Mirrors NotificationRule_leadDays_check. 0 = the day it is due. */
export const LEAD_DAY_OPTIONS = [60, 30, 14, 7, 0] as const;
export type LeadDays = (typeof LEAD_DAY_OPTIONS)[number];
/** Defaults ON for every kind on both channels (owner call; plan BEAT
 *  "alert delivery default"). Rows in NotificationRule override these. */
export const DEFAULT_LEAD_DAYS: readonly LeadDays[] = [30, 7];

export const EMAIL_STATUSES = ["off", "pending", "sent", "failed", "skipped-not-configured", "no-recipients"] as const;
export type EmailStatus = (typeof EMAIL_STATUSES)[number];
export const EMAIL_STATUS_LABELS: Readonly<Record<EmailStatus, string>> = {
  off: "Email off for this rule",
  pending: "Sending",
  sent: "Emailed",
  failed: "Email failed",
  "skipped-not-configured": "Email skipped — delivery not configured",
  "no-recipients": "Email skipped — no owner/admin with an address",
};

export function isNotificationKind(v: unknown): v is NotificationKind { return typeof v === "string" && (NOTIFICATION_KINDS as readonly string[]).includes(v); }
export function isNotificationChannel(v: unknown): v is NotificationChannel { return typeof v === "string" && (NOTIFICATION_CHANNELS as readonly string[]).includes(v); }
export function isLeadDays(v: unknown): v is LeadDays { return typeof v === "number" && (LEAD_DAY_OPTIONS as readonly number[]).includes(v); }
/** Recent-deliveries window for the in-app bell. */
export const RECENT_DELIVERY_DAYS = 30;
