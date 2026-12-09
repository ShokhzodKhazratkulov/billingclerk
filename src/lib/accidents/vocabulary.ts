/** Client-safe accident vocabulary. This leaf imports nothing (C-8). */
export const DRIVER_CONDITIONS = [
  "NoInjuries",
  "Injured",
  "Hospitalized",
  "Fatality",
] as const;
export type DriverCondition = (typeof DRIVER_CONDITIONS)[number];

export const DRIVER_CONDITION_LABELS: Record<DriverCondition, string> = {
  NoInjuries: "No injuries",
  Injured: "Injured (treated at scene / not hospitalized)",
  Hospitalized: "Injured, hospitalized",
  Fatality: "Fatality",
};

export const PREVENTABILITIES = [
  "Preventable",
  "NonPreventable",
  "Undetermined",
] as const;
export type Preventability = (typeof PREVENTABILITIES)[number];

export const PREVENTABILITY_LABELS: Record<Preventability, string> = {
  Preventable: "Preventable",
  NonPreventable: "Non-preventable",
  Undetermined: "Undetermined",
};

export const OCCURRED_TIME_SOURCE = "^([01][0-9]|2[0-3]):[0-5][0-9]$";
export const OCCURRED_TIME_RE = new RegExp(OCCURRED_TIME_SOURCE);

export function formatAccidentNumber(yearUTC: number, sequence: number): string {
  return `ACC-${yearUTC}-${String(sequence).padStart(4, "0")}`;
}

export const ACCIDENT_NUMBER_PATTERN = /^ACC-\d{4}-\d{4,}$/;
export const REGISTER_RETENTION_YEARS = 3;
export const MAX_COUNT = 1000;

export const POST_ACCIDENT_TEST_ELIGIBILITIES = [
  "Unknown",
  "Eligible",
  "NotEligible",
] as const;
export type PostAccidentTestEligibility =
  (typeof POST_ACCIDENT_TEST_ELIGIBILITIES)[number];

export const ACCIDENT_TEXT_LIMITS = {
  state: 40,
  city: 120,
  locationNote: 500,
  driverNameSnapshot: 200,
  policeAgency: 200,
  policeReportNumber: 120,
  narrative: 4000,
} as const;

export const ADJUDICATION_FIELDS = [
  "preventability",
  "drugTestRequired",
  "drugTestCompletedOn",
] as const;
export type AdjudicationField = (typeof ADJUDICATION_FIELDS)[number];

export const ACCIDENT_PATCH_ACTIONS = ["update", "archive", "restore"] as const;
export type AccidentPatchAction = (typeof ACCIDENT_PATCH_ACTIONS)[number];

export const ACCIDENT_REFUSAL_CODES = [
  "not-found",
  "archived",
  "not-archived",
  "stale-version",
  "accident-year-immutable",
  "driver-not-found",
  "truck-not-found",
  "trailer-not-found",
  "trip-not-found",
  "load-not-found",
  "idempotency-conflict",
  "driver-name-required",
  "accident-location-required",
  "drug-test-required-by-rule",
  "drug-test-driver-ineligible",
  "condition-contradicts-counts",
  "accident-has-live-claims",
  "load-required",
  "no-delivery-damages",
] as const;
export type AccidentRefusalCode = (typeof ACCIDENT_REFUSAL_CODES)[number];

export const SEED_SKIP_REASONS = [
  "delivery-unsigned",
  "no-delivery-damages",
  "inspection-voided",
  "no-inspection",
  "claim-exists",
  "delivered-before-accident",
] as const;
export type SeedSkipReason = (typeof SEED_SKIP_REASONS)[number];
