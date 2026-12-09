/** Client-safe contracts for proactive, in-app-only Trip opportunity watches. */
import { z } from "zod";

export const TRIP_OPPORTUNITY_WATCH_MIN_CADENCE_MINUTES = 15;
export const TRIP_OPPORTUNITY_WATCH_MAX_CADENCE_MINUTES = 1_440;
export const TRIP_OPPORTUNITY_WATCH_MAX_DISTANCE_METERS = 1_609_344;
export const TRIP_OPPORTUNITY_WATCH_MAX_GROSS_CENTS = 100_000_000;
export const TRIP_OPPORTUNITY_WATCH_MAX_GROSS_PER_MILE_CENTS = 100_000;
export const TRIP_OPPORTUNITY_WATCH_MAX_ALERTS_PER_RUN = 5;
export const TRIP_OPPORTUNITY_WATCH_MIN_TTL_MINUTES = 60;
export const TRIP_OPPORTUNITY_WATCH_MAX_TTL_MINUTES = 10_080;
export const TRIP_OPPORTUNITY_ALERT_LIST_MAX = 50;

export const TRIP_OPPORTUNITY_WATCH_RESULT_CODES = [
  "alerted",
  "no_match",
  "trip_unavailable",
  "source_invalid",
  "config_invalid",
  "provider_unavailable",
  "rate_limited",
  "stale",
  "feature_disabled",
] as const;
export type TripOpportunityWatchResultCode =
  (typeof TRIP_OPPORTUNITY_WATCH_RESULT_CODES)[number];

export const TRIP_OPPORTUNITY_ALERT_STATUSES = [
  "New",
  "Viewed",
  "Dismissed",
  "Accepted",
  "Expired",
] as const;
export type TripOpportunityAlertStatus =
  (typeof TRIP_OPPORTUNITY_ALERT_STATUSES)[number];

export const TRIP_OPPORTUNITY_ALERT_REVIEW_STATES = [
  "current",
  "watch_changed",
  "watch_disabled",
  "trip_changed",
  "trip_not_planning",
  "source_changed",
  "source_unavailable",
  "verification_deferred",
  "expired",
  "terminal",
] as const;
export type TripOpportunityAlertReviewState =
  (typeof TRIP_OPPORTUNITY_ALERT_REVIEW_STATES)[number];

const nullableBoundedInteger = (maximum: number) =>
  z.number().int().min(0).max(maximum).nullable();

export const tripOpportunityWatchPutSchema = z
  .object({
    expectedVersion: z.number().int().positive().nullable(),
    cadenceMinutes: z
      .number()
      .int()
      .min(TRIP_OPPORTUNITY_WATCH_MIN_CADENCE_MINUTES)
      .max(TRIP_OPPORTUNITY_WATCH_MAX_CADENCE_MINUTES),
    maxIncrementalDistanceMeters: z
      .number()
      .int()
      .min(1)
      .max(TRIP_OPPORTUNITY_WATCH_MAX_DISTANCE_METERS),
    minGrossPerIncrementalMileCents: z
      .number()
      .int()
      .min(0)
      .max(TRIP_OPPORTUNITY_WATCH_MAX_GROSS_PER_MILE_CENTS),
    minConfirmedGrossCents: nullableBoundedInteger(
      TRIP_OPPORTUNITY_WATCH_MAX_GROSS_CENTS
    ),
    minDeadheadReductionMeters: nullableBoundedInteger(
      TRIP_OPPORTUNITY_WATCH_MAX_DISTANCE_METERS
    ),
    maxAlertsPerRun: z
      .number()
      .int()
      .min(1)
      .max(TRIP_OPPORTUNITY_WATCH_MAX_ALERTS_PER_RUN),
    alertTtlMinutes: z
      .number()
      .int()
      .min(TRIP_OPPORTUNITY_WATCH_MIN_TTL_MINUTES)
      .max(TRIP_OPPORTUNITY_WATCH_MAX_TTL_MINUTES),
  })
  .strict();

export const tripOpportunityWatchDisableSchema = z
  .object({ expectedVersion: z.number().int().positive() })
  .strict();

export const tripOpportunityAlertActionSchema = z
  .object({ expectedVersion: z.number().int().positive() })
  .strict();

export const tripOpportunityAlertAcceptSchema = z
  .object({
    requestId: z.string().trim().min(1).max(191),
    expectedVersion: z.number().int().positive(),
  })
  .strict();

export const tripOpportunityAlertListQuerySchema = z
  .object({
    status: z.enum(TRIP_OPPORTUNITY_ALERT_STATUSES).optional(),
    tripId: z.string().trim().min(1).max(100).optional(),
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(TRIP_OPPORTUNITY_ALERT_LIST_MAX)
      .default(25),
  })
  .strict();

export type TripOpportunityWatchPutInput = z.infer<
  typeof tripOpportunityWatchPutSchema
>;
export type TripOpportunityWatchDisableInput = z.infer<
  typeof tripOpportunityWatchDisableSchema
>;
export type TripOpportunityAlertActionInput = z.infer<
  typeof tripOpportunityAlertActionSchema
>;
export type TripOpportunityAlertAcceptInput = z.infer<
  typeof tripOpportunityAlertAcceptSchema
>;
export type TripOpportunityAlertListQuery = z.infer<
  typeof tripOpportunityAlertListQuerySchema
>;

export interface TripOpportunityWatchView {
  id: string;
  tripId: string;
  enabled: boolean;
  version: number;
  cadenceMinutes: number;
  maxIncrementalDistanceMeters: number;
  minGrossPerIncrementalMileCents: number;
  minConfirmedGrossCents: number | null;
  minDeadheadReductionMeters: number | null;
  maxAlertsPerRun: number;
  alertTtlMinutes: number;
  nextRunAt: string;
  lastRunAt: string | null;
  lastRunResultCode: TripOpportunityWatchResultCode | null;
  lastAlertCount: number | null;
  consecutiveFailures: number;
  disabledAt: string | null;
  createdAt: string;
  updatedAt: string;
  source: "available_haulspan_loads";
  delivery: "in_app_only";
}

export interface TripOpportunityAlertMetricSnapshot {
  rank: number;
  pickupInsertIndex: number;
  deliveryInsertIndex: number;
  incrementalDistanceMeters: number;
  incrementalDurationSeconds: number;
  deadheadReductionMeters: number | null;
  emptySlotMeterUnitsReduction: number | null;
  confirmedGrossCents: number;
  incrementalContributionCents: number | null;
  grossPerIncrementalMileCents: number;
  contributionPerIncrementalMileCents: number | null;
}

export interface TripOpportunityAlertView {
  id: string;
  watchId: string;
  tripId: string;
  loadId: string;
  status: TripOpportunityAlertStatus;
  version: number;
  watchVersion: number;
  tripVersion: number;
  sourceFingerprint: string;
  reviewState: TripOpportunityAlertReviewState;
  metrics: TripOpportunityAlertMetricSnapshot;
  expiresAt: string;
  viewedAt: string | null;
  dismissedAt: string | null;
  acceptedAt: string | null;
  expiredAt: string | null;
  createdAt: string;
  updatedAt: string;
  source: "available_haulspan_loads";
  provider: "mapbox";
  delivery: "in_app_only";
  trip: { tripNumber: string; href: string };
  load: {
    loadNumber: string | null;
    customerName: string;
    origin: string;
    destination: string;
    status: string;
    billingHref: string;
  };
}

export interface TripOpportunityAlertListResponse {
  alerts: TripOpportunityAlertView[];
  truncated: boolean;
}

export interface TripOpportunityAlertActionReceipt {
  id: string;
  status: TripOpportunityAlertStatus;
  version: number;
}

export interface TripOpportunityAlertAcceptReceipt {
  trip: {
    tripId: string;
    tripNumber: string;
    status: string;
    version: number;
    effect: "load_added";
    subjectId?: string;
  };
  alert: TripOpportunityAlertActionReceipt & { status: "Accepted" };
}
