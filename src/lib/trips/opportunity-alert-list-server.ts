import "server-only";

import type { Prisma } from "@prisma/client";
import { captureError } from "@/lib/observe";
import type {
  TripOpportunityAlertListQuery,
  TripOpportunityAlertListResponse,
  TripOpportunityAlertReviewState,
  TripOpportunityAlertStatus,
  TripOpportunityAlertView,
} from "./opportunity-watch-contract";
import { readTripOpportunitySourceTx } from "./opportunity-source-server";

const ACTIVE_ALERT_STATUSES: TripOpportunityAlertStatus[] = ["New", "Viewed"];
export const TRIP_OPPORTUNITY_ALERT_CURRENTNESS_TRIP_LIMIT = 5;
const alertSelect = {
  id: true,
  watchId: true,
  tripId: true,
  loadId: true,
  status: true,
  version: true,
  watchVersion: true,
  tripVersion: true,
  sourceFingerprint: true,
  rank: true,
  pickupInsertIndex: true,
  deliveryInsertIndex: true,
  incrementalDistanceMeters: true,
  incrementalDurationSeconds: true,
  deadheadReductionMeters: true,
  emptySlotMeterUnitsReduction: true,
  confirmedGrossCents: true,
  incrementalContributionCents: true,
  grossPerIncrementalMileCents: true,
  contributionPerIncrementalMileCents: true,
  expiresAt: true,
  viewedAt: true,
  dismissedAt: true,
  acceptedAt: true,
  expiredAt: true,
  createdAt: true,
  updatedAt: true,
  watch: { select: { enabled: true, version: true } },
  trip: { select: { tripNumber: true, status: true, version: true } },
  load: {
    select: {
      loadNumber: true,
      customerName: true,
      origin: true,
      destination: true,
      status: true,
    },
  },
} satisfies Prisma.TripOpportunityAlertSelect;

type AlertRow = Prisma.TripOpportunityAlertGetPayload<{
  select: typeof alertSelect;
}>;

function preSourceReviewState(
  row: AlertRow,
  now: Date
): TripOpportunityAlertReviewState | null {
  if (row.status === "Expired" || row.expiresAt <= now) return "expired";
  if (!ACTIVE_ALERT_STATUSES.includes(row.status as TripOpportunityAlertStatus)) {
    return "terminal";
  }
  if (!row.watch.enabled) return "watch_disabled";
  if (row.watch.version !== row.watchVersion) return "watch_changed";
  if (row.trip.status !== "Planning") return "trip_not_planning";
  if (row.trip.version !== row.tripVersion) return "trip_changed";
  return null;
}

function alertView(
  row: AlertRow,
  reviewState: TripOpportunityAlertReviewState
): TripOpportunityAlertView {
  return {
    id: row.id,
    watchId: row.watchId,
    tripId: row.tripId,
    loadId: row.loadId,
    status: row.status as TripOpportunityAlertStatus,
    version: row.version,
    watchVersion: row.watchVersion,
    tripVersion: row.tripVersion,
    sourceFingerprint: row.sourceFingerprint,
    reviewState,
    metrics: {
      rank: row.rank,
      pickupInsertIndex: row.pickupInsertIndex,
      deliveryInsertIndex: row.deliveryInsertIndex,
      incrementalDistanceMeters: row.incrementalDistanceMeters,
      incrementalDurationSeconds: row.incrementalDurationSeconds,
      deadheadReductionMeters: row.deadheadReductionMeters,
      emptySlotMeterUnitsReduction: row.emptySlotMeterUnitsReduction,
      confirmedGrossCents: row.confirmedGrossCents,
      incrementalContributionCents: row.incrementalContributionCents,
      grossPerIncrementalMileCents: row.grossPerIncrementalMileCents,
      contributionPerIncrementalMileCents: row.contributionPerIncrementalMileCents,
    },
    expiresAt: row.expiresAt.toISOString(),
    viewedAt: row.viewedAt?.toISOString() ?? null,
    dismissedAt: row.dismissedAt?.toISOString() ?? null,
    acceptedAt: row.acceptedAt?.toISOString() ?? null,
    expiredAt: row.expiredAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    source: "available_haulspan_loads",
    provider: "mapbox",
    delivery: "in_app_only",
    trip: {
      tripNumber: row.trip.tripNumber,
      href: `/trips?trip=${encodeURIComponent(row.tripId)}`,
    },
    load: {
      ...row.load,
      billingHref: `/billing?load=${encodeURIComponent(row.loadId)}`,
    },
  };
}

/** Bounded active-alert read that never presents an old decision as current. */
export async function listTripOpportunityAlertsTx(
  tx: Prisma.TransactionClient,
  orgId: string,
  query: TripOpportunityAlertListQuery,
  now = new Date()
): Promise<TripOpportunityAlertListResponse> {
  const rows = await tx.tripOpportunityAlert.findMany({
    where: {
      orgId,
      ...(query.tripId ? { tripId: query.tripId } : {}),
      ...(query.status
        ? {
            status: query.status,
            ...(ACTIVE_ALERT_STATUSES.includes(query.status)
              ? { expiresAt: { gt: now } }
              : {}),
          }
        : { status: { in: ACTIVE_ALERT_STATUSES }, expiresAt: { gt: now } }),
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: query.limit + 1,
    select: alertSelect,
  });
  const page = rows.slice(0, query.limit);
  const fingerprints = new Map<string, string | null>();
  const deferredTripIds = new Set<string>();
  for (const row of page) {
    if (
      preSourceReviewState(row, now) !== null ||
      fingerprints.has(row.tripId) ||
      deferredTripIds.has(row.tripId)
    ) continue;
    if (fingerprints.size >= TRIP_OPPORTUNITY_ALERT_CURRENTNESS_TRIP_LIMIT) {
      deferredTripIds.add(row.tripId);
      continue;
    }
    try {
      const source = await readTripOpportunitySourceTx(
        tx,
        orgId,
        row.tripId,
        row.trip.version
      );
      fingerprints.set(row.tripId, source?.sourceFingerprint ?? null);
    } catch (error) {
      fingerprints.set(row.tripId, null);
      captureError(error, {
        scope: "trip.opportunity-alerts.currentness",
        extra: { orgId, tripId: row.tripId },
      });
    }
  }
  return {
    alerts: page.map((row) => {
      const preSource = preSourceReviewState(row, now);
      const currentFingerprint = fingerprints.get(row.tripId);
      const reviewState = preSource ?? (
        deferredTripIds.has(row.tripId)
          ? "verification_deferred"
          : currentFingerprint == null
          ? "source_unavailable"
          : currentFingerprint === row.sourceFingerprint
            ? "current"
            : "source_changed"
      );
      return alertView(row, reviewState);
    }),
    truncated: rows.length > query.limit,
  };
}
