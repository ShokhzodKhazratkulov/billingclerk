import "server-only";

import type { Prisma } from "@prisma/client";
import {
  MAPBOX_ROUTE_TIMEOUT_MS,
  MAPBOX_STYLE_URL,
  mapboxDirections,
  mapboxDirectionsRequestCount,
  publicMapboxToken,
} from "./mapbox-navigation-server";
import {
  incompleteTripScenarioRoute,
  prepareTripScenarioRoute,
  readyTripScenarioRoute,
  routableScenarioPoints,
  tripScenarioRouteDelta,
} from "./scenario-route-plan";
import type { TripScenarioRouteResponse } from "./scenario-route-contract";
import type {
  TripScenarioPreview,
  TripScenarioPreviewInput,
} from "./scenario-contract";
import { previewTripScenario } from "./scenario-server";
import { driverDayBounds } from "./builder-data";
import { resolveTripCompensationPolicyTx } from "./compensation-policy-server";
import { readTripSettingsTx } from "./settings";
import type { TripCompensationPolicyInput } from "./types";

export interface TripScenarioRouteSource {
  preview: TripScenarioPreview;
  driverPayEnabled: boolean;
  policy: TripCompensationPolicyInput | null;
}

export async function readTripScenarioRouteSourceTx(
  tx: Prisma.TransactionClient,
  orgId: string,
  userId: string,
  input: TripScenarioPreviewInput
): Promise<TripScenarioRouteSource> {
  const preview = await previewTripScenario(tx, orgId, input, { userId });
  const settings = await readTripSettingsTx(tx, orgId);
  const policy = settings.driverPayEnabled
    ? await resolveTripCompensationPolicyTx(
        tx,
        orgId,
        input.driverId,
        driverDayBounds(input.pickupDate).start
      )
    : null;
  return {
    preview,
    driverPayEnabled: settings.driverPayEnabled,
    policy: policy?.input ?? null,
  };
}

function baselineReason(
  preview: TripScenarioPreview
): "no_booked_loads" | "no_speculative_candidates" | null {
  if (preview.plan.bookedLoadCount === 0) return "no_booked_loads";
  if (preview.plan.candidateCount === 0) return "no_speculative_candidates";
  return null;
}

/** Exact number of paid Directions requests; incomplete plans cost zero. */
export function tripScenarioRouteProviderRequestCost(
  source: TripScenarioRouteSource
): number {
  const scenario = prepareTripScenarioRoute(source.preview, "scenario");
  const scenarioPoints = routableScenarioPoints(scenario);
  if (!("points" in scenarioPoints)) return 0;
  let cost = mapboxDirectionsRequestCount(scenarioPoints.points.length);
  if (baselineReason(source.preview) == null) {
    const baseline = prepareTripScenarioRoute(source.preview, "booked_baseline");
    const baselinePoints = routableScenarioPoints(baseline);
    if ("points" in baselinePoints) {
      cost += mapboxDirectionsRequestCount(baselinePoints.points.length);
    }
  }
  if (!Number.isSafeInteger(cost) || cost < 1) {
    throw new RangeError("Scenario route provider cost must be a positive safe integer");
  }
  return cost;
}

/**
 * Run one paid what-if route under a shared 30-second deadline. The booked-only
 * baseline is calculated only when candidates actually change a booked plan.
 */
export async function calculateTripScenarioRoute(
  source: TripScenarioRouteSource,
  fetcher: typeof fetch = fetch,
  requestSignal?: AbortSignal,
  now = new Date()
): Promise<TripScenarioRouteResponse> {
  const scenarioPrepared = prepareTripScenarioRoute(source.preview, "scenario");
  const scenarioIncomplete = incompleteTripScenarioRoute(
    scenarioPrepared,
    source.driverPayEnabled,
    source.policy
  );
  if (scenarioIncomplete) {
    return {
      scenarioFingerprint: source.preview.scenarioFingerprint,
      generatedAt: now.toISOString(),
      map: { publicToken: publicMapboxToken(), styleUrl: MAPBOX_STYLE_URL },
      scenario: scenarioIncomplete,
      baseline: null,
      baselineReason: "scenario_route_incomplete",
      delta: null,
    };
  }

  const deadline = AbortSignal.any([
    AbortSignal.timeout(MAPBOX_ROUTE_TIMEOUT_MS),
    ...(requestSignal ? [requestSignal] : []),
  ]);
  const scenarioPoints = routableScenarioPoints(scenarioPrepared);
  if (!("points" in scenarioPoints)) {
    throw new Error("Scenario routability changed within a pure calculation");
  }
  const scenarioLegs = await mapboxDirections(
    scenarioPoints.points,
    fetcher,
    deadline
  );
  const scenario = readyTripScenarioRoute({
    prepared: scenarioPrepared,
    routedLegs: scenarioLegs,
    driverPayEnabled: source.driverPayEnabled,
    policy: source.policy,
  });
  const notMeaningful = baselineReason(source.preview);
  if (notMeaningful) {
    return {
      scenarioFingerprint: source.preview.scenarioFingerprint,
      generatedAt: now.toISOString(),
      map: { publicToken: publicMapboxToken(), styleUrl: MAPBOX_STYLE_URL },
      scenario,
      baseline: null,
      baselineReason: notMeaningful,
      delta: null,
    };
  }

  const baselinePrepared = prepareTripScenarioRoute(
    source.preview,
    "booked_baseline"
  );
  const baselineIncomplete = incompleteTripScenarioRoute(
    baselinePrepared,
    source.driverPayEnabled,
    source.policy
  );
  if (baselineIncomplete) {
    return {
      scenarioFingerprint: source.preview.scenarioFingerprint,
      generatedAt: now.toISOString(),
      map: { publicToken: publicMapboxToken(), styleUrl: MAPBOX_STYLE_URL },
      scenario,
      baseline: baselineIncomplete,
      baselineReason: "baseline_route_incomplete",
      delta: null,
    };
  }
  const baselinePoints = routableScenarioPoints(baselinePrepared);
  if (!("points" in baselinePoints)) {
    throw new Error("Baseline routability changed within a pure calculation");
  }
  const baselineLegs = await mapboxDirections(
    baselinePoints.points,
    fetcher,
    deadline
  );
  const baseline = readyTripScenarioRoute({
    prepared: baselinePrepared,
    routedLegs: baselineLegs,
    driverPayEnabled: source.driverPayEnabled,
    policy: source.policy,
  });
  return {
    scenarioFingerprint: source.preview.scenarioFingerprint,
    generatedAt: now.toISOString(),
    map: { publicToken: publicMapboxToken(), styleUrl: MAPBOX_STYLE_URL },
    scenario,
    baseline,
    baselineReason: null,
    delta: tripScenarioRouteDelta(scenario, baseline),
  };
}
