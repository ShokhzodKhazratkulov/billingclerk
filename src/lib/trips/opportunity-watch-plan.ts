/** Pure thresholding and persistence-shape validation for proactive alerts. */
import type { TripOpportunityCandidate } from "./opportunity-contract";
import type { TripOpportunityAlertMetricSnapshot } from "./opportunity-watch-contract";

const MAX_INT_METRIC = 2_000_000_000;
const MAX_GROSS_CENTS = 100_000_000;
const MAX_MONEY_PER_MILE_CENTS = 1_000_000;

export interface TripOpportunityWatchThresholds {
  maxIncrementalDistanceMeters: number;
  minGrossPerIncrementalMileCents: number;
  minConfirmedGrossCents: number | null;
  minDeadheadReductionMeters: number | null;
  maxAlertsPerRun: number;
}

export interface PlannedTripOpportunityAlert {
  loadId: string;
  metrics: TripOpportunityAlertMetricSnapshot;
}

export interface TripOpportunityAlertPlan {
  matches: PlannedTripOpportunityAlert[];
  evaluatedCount: number;
  invalidMetricCount: number;
}

function integerInRange(
  value: number,
  minimum: number,
  maximum: number
): boolean {
  return Number.isSafeInteger(value) && value >= minimum && value <= maximum;
}

function nullableIntegerInRange(
  value: number | null,
  minimum: number,
  maximum: number
): boolean {
  return value == null || integerInRange(value, minimum, maximum);
}

function metricSnapshot(
  candidate: TripOpportunityCandidate
): TripOpportunityAlertMetricSnapshot | null {
  const confirmedGrossCents = candidate.metrics.confirmedGrossCents.value;
  const grossPerIncrementalMileCents =
    candidate.metrics.grossPerIncrementalMileCents.value;
  const incrementalContributionCents =
    candidate.metrics.incrementalContributionCents.value;
  const contributionPerIncrementalMileCents =
    candidate.metrics.contributionPerIncrementalMileCents.value;
  const deadheadReductionMeters = candidate.metrics.deadheadReductionMeters.value;
  const emptySlotMeterUnitsReduction =
    candidate.metrics.emptySlotMeterUnitsReduction.value;

  if (
    !candidate.loadId ||
    !integerInRange(candidate.rank, 1, 5) ||
    !integerInRange(candidate.pickupInsertIndex, 0, 250) ||
    !integerInRange(candidate.deliveryInsertIndex, 1, 250) ||
    candidate.pickupInsertIndex >= candidate.deliveryInsertIndex ||
    !integerInRange(candidate.metrics.incrementalDistanceMeters, 0, MAX_INT_METRIC) ||
    !integerInRange(candidate.metrics.incrementalDurationSeconds, 0, MAX_INT_METRIC) ||
    confirmedGrossCents == null ||
    !integerInRange(confirmedGrossCents, 0, MAX_GROSS_CENTS) ||
    grossPerIncrementalMileCents == null ||
    !integerInRange(
      grossPerIncrementalMileCents,
      0,
      MAX_MONEY_PER_MILE_CENTS
    ) ||
    !nullableIntegerInRange(
      incrementalContributionCents,
      -MAX_GROSS_CENTS,
      MAX_GROSS_CENTS
    ) ||
    !nullableIntegerInRange(
      contributionPerIncrementalMileCents,
      -MAX_MONEY_PER_MILE_CENTS,
      MAX_MONEY_PER_MILE_CENTS
    ) ||
    !nullableIntegerInRange(
      deadheadReductionMeters,
      -MAX_INT_METRIC,
      MAX_INT_METRIC
    ) ||
    !nullableIntegerInRange(
      emptySlotMeterUnitsReduction,
      -MAX_INT_METRIC,
      MAX_INT_METRIC
    )
  ) {
    return null;
  }

  return {
    rank: candidate.rank,
    pickupInsertIndex: candidate.pickupInsertIndex,
    deliveryInsertIndex: candidate.deliveryInsertIndex,
    incrementalDistanceMeters: candidate.metrics.incrementalDistanceMeters,
    incrementalDurationSeconds: candidate.metrics.incrementalDurationSeconds,
    deadheadReductionMeters,
    emptySlotMeterUnitsReduction,
    confirmedGrossCents,
    incrementalContributionCents,
    grossPerIncrementalMileCents,
    contributionPerIncrementalMileCents,
  };
}

function passesThresholds(
  thresholds: TripOpportunityWatchThresholds,
  metrics: TripOpportunityAlertMetricSnapshot
): boolean {
  if (
    metrics.incrementalDistanceMeters >
      thresholds.maxIncrementalDistanceMeters ||
    metrics.grossPerIncrementalMileCents <
      thresholds.minGrossPerIncrementalMileCents
  ) {
    return false;
  }
  if (
    thresholds.minConfirmedGrossCents != null &&
    metrics.confirmedGrossCents < thresholds.minConfirmedGrossCents
  ) {
    return false;
  }
  return !(
    thresholds.minDeadheadReductionMeters != null &&
    (metrics.deadheadReductionMeters == null ||
      metrics.deadheadReductionMeters < thresholds.minDeadheadReductionMeters)
  );
}

export function planTripOpportunityAlerts(
  thresholds: TripOpportunityWatchThresholds,
  candidates: readonly TripOpportunityCandidate[]
): TripOpportunityAlertPlan {
  const matches: PlannedTripOpportunityAlert[] = [];
  let invalidMetricCount = 0;
  const ordered = [...candidates].sort(
    (left, right) => left.rank - right.rank || left.loadId.localeCompare(right.loadId)
  );
  for (const candidate of ordered) {
    const metrics = metricSnapshot(candidate);
    if (!metrics) {
      invalidMetricCount += 1;
      continue;
    }
    if (!passesThresholds(thresholds, metrics)) continue;
    if (matches.length < thresholds.maxAlertsPerRun) {
      matches.push({ loadId: candidate.loadId, metrics });
    }
  }
  return {
    matches,
    evaluatedCount: candidates.length,
    invalidMetricCount,
  };
}
