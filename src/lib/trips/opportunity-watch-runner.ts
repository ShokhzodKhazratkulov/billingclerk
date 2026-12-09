import "server-only";

import { createHash, randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { logAction, systemActor } from "@/lib/audit";
import { captureError } from "@/lib/observe";
import { checkRateLimit, isRateLimitConfigured } from "@/lib/rate-limit";
import { withOrg } from "@/lib/with-org";
import {
  tripOpportunityWatchPutSchema,
  type TripOpportunityWatchResultCode,
} from "./opportunity-watch-contract";
import { planTripOpportunityAlerts } from "./opportunity-watch-plan";
import { expireStaleTripOpportunityAlertsTx } from "./opportunity-watch-alert-state";
import {
  calculateTripOpportunityEvaluation,
  prepareTripOpportunityEvaluation,
} from "./opportunity-server";
import {
  readTripOpportunitySourceTx,
  type TripOpportunitySource,
} from "./opportunity-source-server";
import { isMapboxNavigationConfigured } from "./mapbox-navigation-server";
import { TripRoutePlanError } from "./route-plan-server";
import {
  advanceTripOpportunityWatch,
  disableClaimedTripOpportunityWatchTx,
  settleTripOpportunityWatchTx,
} from "./opportunity-watch-schedule";
import {
  readTripSettingsTx,
  requireTripWritesEnabledTx,
  TripOperationsDisabledError,
} from "./settings";

export const TRIP_OPPORTUNITY_WATCH_LEASE_TTL_MS = 90_000;
const SYSTEM_BUDGET_ACTOR = "system:trip-opportunity-watch";

interface ClaimedWatchConfiguration {
  orgId: string;
  id: string;
  tripId: string;
  version: number;
  cadenceMinutes: number;
  maxIncrementalDistanceMeters: number;
  minGrossPerIncrementalMileCents: number;
  minConfirmedGrossCents: number | null;
  minDeadheadReductionMeters: number | null;
  maxAlertsPerRun: number;
  alertTtlMinutes: number;
}

interface ClaimedWatchSnapshot {
  watch: ClaimedWatchConfiguration;
  source: TripOpportunitySource | null;
  state:
    | "ready"
    | "feature_disabled"
    | "config_invalid"
    | "trip_unavailable"
    | "trip_not_planning";
}

export interface TripOpportunityWatchRunResult {
  watchId: string;
  tripId: string;
  resultCode: TripOpportunityWatchResultCode | "lost_lease";
  alertCount: number;
  providerRequestCount: number;
  settled: boolean;
}

export interface TripOpportunityWatchRunnerDependencies {
  readSnapshot: typeof readClaimedWatchSnapshot;
  prepare: typeof prepareTripOpportunityEvaluation;
  budgetConfigured: typeof isRateLimitConfigured;
  checkBudget: typeof checkRateLimit;
  mapboxConfigured: typeof isMapboxNavigationConfigured;
  calculate: typeof calculateTripOpportunityEvaluation;
  persist: typeof persistFreshTripOpportunityAlerts;
  settle: typeof settleClaimedWatch;
  disable: typeof disableClaimedWatch;
}

const defaultDependencies: TripOpportunityWatchRunnerDependencies = {
  readSnapshot: readClaimedWatchSnapshot,
  prepare: prepareTripOpportunityEvaluation,
  budgetConfigured: isRateLimitConfigured,
  checkBudget: checkRateLimit,
  mapboxConfigured: isMapboxNavigationConfigured,
  calculate: calculateTripOpportunityEvaluation,
  persist: persistFreshTripOpportunityAlerts,
  settle: settleClaimedWatch,
  disable: disableClaimedWatch,
};

function configurationInput(row: ClaimedWatchConfiguration) {
  return {
    expectedVersion: row.version,
    cadenceMinutes: row.cadenceMinutes,
    maxIncrementalDistanceMeters: row.maxIncrementalDistanceMeters,
    minGrossPerIncrementalMileCents: row.minGrossPerIncrementalMileCents,
    minConfirmedGrossCents: row.minConfirmedGrossCents,
    minDeadheadReductionMeters: row.minDeadheadReductionMeters,
    maxAlertsPerRun: row.maxAlertsPerRun,
    alertTtlMinutes: row.alertTtlMinutes,
  };
}

export async function readClaimedWatchSnapshot(
  orgId: string,
  watchId: string,
  expectedVersion: number,
  leaseOwner: string,
  now: Date
): Promise<ClaimedWatchSnapshot | null> {
  return withOrg(orgId, async (tx) => {
    const watch = await tx.tripOpportunityWatch.findFirst({
      where: {
        id: watchId,
        orgId,
        version: expectedVersion,
        enabled: true,
        leaseOwner,
        leaseUntil: { gt: now },
      },
      select: {
        id: true,
        tripId: true,
        version: true,
        cadenceMinutes: true,
        maxIncrementalDistanceMeters: true,
        minGrossPerIncrementalMileCents: true,
        minConfirmedGrossCents: true,
        minDeadheadReductionMeters: true,
        maxAlertsPerRun: true,
        alertTtlMinutes: true,
        trip: { select: { version: true, status: true } },
      },
    });
    if (!watch) return null;
    const configuration: ClaimedWatchConfiguration = { orgId, ...watch };
    if (!tripOpportunityWatchPutSchema.safeParse(configurationInput(configuration)).success) {
      return { watch: configuration, source: null, state: "config_invalid" };
    }
    const settings = await readTripSettingsTx(tx, orgId);
    if (!settings.tripsEnabled) {
      return { watch: configuration, source: null, state: "feature_disabled" };
    }
    if (watch.trip.status !== "Planning") {
      return { watch: configuration, source: null, state: "trip_not_planning" };
    }
    let source: TripOpportunitySource | null;
    try {
      source = await readTripOpportunitySourceTx(
        tx,
        orgId,
        watch.tripId,
        watch.trip.version
      );
    } catch (error) {
      if (error instanceof TripRoutePlanError && error.code === "trip_route_stale") {
        return { watch: configuration, source: null, state: "trip_unavailable" };
      }
      throw error;
    }
    return {
      watch: configuration,
      source,
      state: source ? "ready" : "trip_unavailable",
    };
  }, { isolationLevel: "RepeatableRead" });
}

function fingerprint(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value), "utf8").digest("hex");
}

function alertFingerprint(
  watch: ClaimedWatchConfiguration,
  source: TripOpportunitySource,
  loadId: string,
  metrics: ReturnType<typeof planTripOpportunityAlerts>["matches"][number]["metrics"]
): string {
  return fingerprint({
    watchId: watch.id,
    watchVersion: watch.version,
    tripId: watch.tripId,
    tripVersion: source.tripVersion,
    sourceFingerprint: source.sourceFingerprint,
    loadId,
    metrics,
  });
}

async function settleOrThrow(
  tx: Prisma.TransactionClient,
  watch: ClaimedWatchConfiguration,
  leaseOwner: string,
  now: Date,
  resultCode: TripOpportunityWatchResultCode,
  alertCount: number
): Promise<void> {
  const settled = await settleTripOpportunityWatchTx(tx, {
    orgId: watch.orgId,
    watchId: watch.id,
    expectedVersion: watch.version,
    leaseOwner,
    now,
    nextRunAt: advanceTripOpportunityWatch(now, watch.cadenceMinutes),
    resultCode,
    alertCount,
  });
  if (!settled) throw new Error("Trip opportunity watch lease was lost before settle.");
}

/** Re-read source after paid routing, then insert+settle in one transaction. */
export async function persistFreshTripOpportunityAlerts(
  snapshot: ClaimedWatchSnapshot,
  leaseOwner: string,
  result: Awaited<ReturnType<typeof calculateTripOpportunityEvaluation>>,
  now: Date
): Promise<{ resultCode: TripOpportunityWatchResultCode; alertCount: number }> {
  return withOrg(snapshot.watch.orgId, async (tx) => {
    await requireTripWritesEnabledTx(tx, snapshot.watch.orgId);
    const claimed = await tx.tripOpportunityWatch.findFirst({
      where: {
        id: snapshot.watch.id,
        orgId: snapshot.watch.orgId,
        version: snapshot.watch.version,
        enabled: true,
        leaseOwner,
        leaseUntil: { gt: now },
      },
      select: { id: true, trip: { select: { version: true } } },
    });
    if (!claimed || !snapshot.source) {
      throw new Error("Trip opportunity watch lease changed during evaluation.");
    }
    let current: TripOpportunitySource | null;
    try {
      current = await readTripOpportunitySourceTx(
        tx,
        snapshot.watch.orgId,
        snapshot.watch.tripId,
        claimed.trip.version
      );
    } catch (error) {
      if (error instanceof TripRoutePlanError && error.code === "trip_route_stale") {
        current = null;
      } else {
        throw error;
      }
    }
    if (current) {
      await expireStaleTripOpportunityAlertsTx(tx, {
        orgId: snapshot.watch.orgId,
        watchId: snapshot.watch.id,
        now,
        current: {
          watchVersion: snapshot.watch.version,
          tripVersion: current.tripVersion,
          sourceFingerprint: current.sourceFingerprint,
        },
      });
    } else {
      await expireStaleTripOpportunityAlertsTx(tx, {
        orgId: snapshot.watch.orgId,
        watchId: snapshot.watch.id,
        now,
      });
    }
    if (
      !current ||
      current.tripVersion !== snapshot.source.tripVersion ||
      current.sourceFingerprint !== snapshot.source.sourceFingerprint
    ) {
      await settleOrThrow(tx, snapshot.watch, leaseOwner, now, "stale", 0);
      return { resultCode: "stale", alertCount: 0 };
    }
    if (result.status !== "ready" || result.provider !== "mapbox") {
      await settleOrThrow(tx, snapshot.watch, leaseOwner, now, "source_invalid", 0);
      return { resultCode: "source_invalid", alertCount: 0 };
    }
    const plan = planTripOpportunityAlerts(snapshot.watch, result.opportunities);
    const resultCode =
      plan.matches.length === 0 && plan.invalidMetricCount > 0
        ? "source_invalid"
        : plan.matches.length === 0
          ? "no_match"
          : "alerted";
    const expiresAt = new Date(now.getTime() + snapshot.watch.alertTtlMinutes * 60_000);
    const inserted = plan.matches.length === 0
      ? { count: 0 }
      : await tx.tripOpportunityAlert.createMany({
          data: plan.matches.map(({ loadId, metrics }) => ({
            id: randomUUID(),
            orgId: snapshot.watch.orgId,
            watchId: snapshot.watch.id,
            tripId: snapshot.watch.tripId,
            loadId,
            watchVersion: snapshot.watch.version,
            tripVersion: current.tripVersion,
            alertFingerprint: alertFingerprint(snapshot.watch, current, loadId, metrics),
            sourceFingerprint: current.sourceFingerprint,
            sourceType: "available_haulspan_loads",
            provider: "mapbox",
            ...metrics,
            expiresAt,
          })),
          skipDuplicates: true,
        });
    const settledCode = inserted.count > 0 ? resultCode : "no_match";
    await settleOrThrow(tx, snapshot.watch, leaseOwner, now, settledCode, inserted.count);
    return { resultCode: settledCode, alertCount: inserted.count };
  });
}

export async function settleClaimedWatch(
  snapshot: ClaimedWatchSnapshot,
  leaseOwner: string,
  now: Date,
  resultCode: TripOpportunityWatchResultCode
): Promise<boolean> {
  return withOrg(snapshot.watch.orgId, (tx) =>
    settleTripOpportunityWatchTx(tx, {
      orgId: snapshot.watch.orgId,
      watchId: snapshot.watch.id,
      expectedVersion: snapshot.watch.version,
      leaseOwner,
      now,
      nextRunAt: advanceTripOpportunityWatch(now, snapshot.watch.cadenceMinutes),
      resultCode,
      alertCount: 0,
    })
  );
}

export async function disableClaimedWatch(
  snapshot: ClaimedWatchSnapshot,
  leaseOwner: string,
  now: Date
): Promise<boolean> {
  return withOrg(snapshot.watch.orgId, async (tx) => {
    const actor = systemActor(snapshot.watch.orgId, "trip-opportunity-watch");
    const disabled = await disableClaimedTripOpportunityWatchTx(tx, {
      orgId: snapshot.watch.orgId,
      watchId: snapshot.watch.id,
      expectedVersion: snapshot.watch.version,
      leaseOwner,
      systemUserId: actor.userId,
      now,
    });
    if (disabled) {
      await expireStaleTripOpportunityAlertsTx(tx, {
        orgId: snapshot.watch.orgId,
        watchId: snapshot.watch.id,
        now,
      });
      await logAction(actor, {
        action: "trip.opportunity_watch.auto_disable",
        entityType: "TripOpportunityWatch",
        entityId: snapshot.watch.id,
        changes: {
          before: { enabled: true, version: snapshot.watch.version },
          after: {
            enabled: false,
            version: snapshot.watch.version + 1,
            reason: "trip_unavailable",
          },
        },
        route: "/api/cron/tick",
      }, tx);
    }
    return disabled;
  });
}

async function budgetsAllow(
  deps: TripOpportunityWatchRunnerDependencies,
  orgId: string,
  cost: number
): Promise<boolean> {
  for (const key of [orgId, `${orgId}:${SYSTEM_BUDGET_ACTOR}`]) {
    if (!(await deps.checkBudget("tripRoute", key, cost)).ok) return false;
  }
  return true;
}

export async function runClaimedTripOpportunityWatch(
  input: {
    orgId: string;
    watchId: string;
    tripId: string;
    expectedVersion: number;
    leaseOwner: string;
    now: Date;
    signal?: AbortSignal;
    fetcher?: typeof fetch;
  },
  overrides: Partial<TripOpportunityWatchRunnerDependencies> = {}
): Promise<TripOpportunityWatchRunResult> {
  const deps = { ...defaultDependencies, ...overrides };
  const snapshot = await deps.readSnapshot(
    input.orgId,
    input.watchId,
    input.expectedVersion,
    input.leaseOwner,
    input.now
  );
  if (!snapshot) {
    return {
      watchId: input.watchId,
      tripId: input.tripId,
      resultCode: "lost_lease",
      alertCount: 0,
      providerRequestCount: 0,
      settled: false,
    };
  }
  if (snapshot.state === "trip_not_planning") {
    const settled = await deps.disable(snapshot, input.leaseOwner, input.now);
    return { watchId: input.watchId, tripId: input.tripId, resultCode: "trip_unavailable", alertCount: 0, providerRequestCount: 0, settled };
  }
  const earlyCode = snapshot.state === "feature_disabled"
    ? "feature_disabled"
    : snapshot.state === "config_invalid"
      ? "config_invalid"
      : snapshot.state === "trip_unavailable"
        ? "trip_unavailable"
        : null;
  if (earlyCode) {
    const settled = await deps.settle(snapshot, input.leaseOwner, input.now, earlyCode);
    return { watchId: input.watchId, tripId: input.tripId, resultCode: earlyCode, alertCount: 0, providerRequestCount: 0, settled };
  }
  const prepared = deps.prepare(snapshot.source as TripOpportunitySource);
  if ("status" in prepared) {
    const settled = await deps.settle(snapshot, input.leaseOwner, input.now, "trip_unavailable");
    return { watchId: input.watchId, tripId: input.tripId, resultCode: "trip_unavailable", alertCount: 0, providerRequestCount: 0, settled };
  }
  const providerRequestCount = prepared.providerRequestCount;
  if (providerRequestCount === 0) {
    const settled = await deps.settle(snapshot, input.leaseOwner, input.now, "no_match");
    return { watchId: input.watchId, tripId: input.tripId, resultCode: "no_match", alertCount: 0, providerRequestCount, settled };
  }
  if (!deps.mapboxConfigured()) {
    const settled = await deps.settle(snapshot, input.leaseOwner, input.now, "provider_unavailable");
    return { watchId: input.watchId, tripId: input.tripId, resultCode: "provider_unavailable", alertCount: 0, providerRequestCount: 0, settled };
  }
  // Interactive dispatch stays available when Redis is down, but this
  // background path may spend provider money without a human in the loop.
  if (!deps.budgetConfigured()) {
    const settled = await deps.settle(snapshot, input.leaseOwner, input.now, "config_invalid");
    return { watchId: input.watchId, tripId: input.tripId, resultCode: "config_invalid", alertCount: 0, providerRequestCount: 0, settled };
  }
  if (!(await budgetsAllow(deps, input.orgId, providerRequestCount))) {
    const settled = await deps.settle(snapshot, input.leaseOwner, input.now, "rate_limited");
    return { watchId: input.watchId, tripId: input.tripId, resultCode: "rate_limited", alertCount: 0, providerRequestCount: 0, settled };
  }
  try {
    const result = await deps.calculate(
      prepared,
      input.fetcher ?? fetch,
      input.signal
    );
    const persisted = await deps.persist(snapshot, input.leaseOwner, result, input.now);
    return {
      watchId: input.watchId,
      tripId: input.tripId,
      ...persisted,
      providerRequestCount,
      settled: true,
    };
  } catch (error) {
    const code: TripOpportunityWatchResultCode =
      error instanceof TripOperationsDisabledError
        ? "feature_disabled"
        : error instanceof TripRoutePlanError
          ? "provider_unavailable"
          : "source_invalid";
    captureError(error, {
      scope: "trip.opportunity-watch.run",
      extra: { orgId: input.orgId, watchId: input.watchId, code },
    });
    const settled = await deps.settle(snapshot, input.leaseOwner, input.now, code);
    return { watchId: input.watchId, tripId: input.tripId, resultCode: code, alertCount: 0, providerRequestCount, settled };
  }
}
