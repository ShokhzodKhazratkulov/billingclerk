import "server-only";

import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import type { Cents } from "@/lib/money";
import { tripGrossCents } from "./economics";
import { analyzeTripCapacity } from "./capacity";
import { calculateTripCompensation, TripCompensationError } from "./compensation";
import { resolveTripCompensationPolicyTx } from "./compensation-policy-server";
import {
  MAPBOX_PROFILE,
  MAPBOX_STYLE_URL,
  mapboxDirections,
  publicMapboxToken,
} from "./mapbox-navigation-server";
import {
  analyzeRoutedTrip,
  routeEconomicsProjection,
  type RoutableTripRoutePoint,
  type TripRouteIncomplete,
  type TripRouteMissingPoint,
  type TripRoutePlan,
  type TripRoutePoint,
} from "./route-plan";
import { TripRoutePlanError } from "./route-plan-error";
import { readTripSettingsTx } from "./settings";
import { TRIP_SETTING_KEYS } from "./settings-contract";
import type {
  CapacityAnalysis,
  TripCompensationPolicyInput,
  TripMovementPlan,
} from "./types";
import type { TripStatus } from "./vocabulary";

export { TripRoutePlanError } from "./route-plan-error";
export type { TripRoutePlanErrorCode } from "./route-plan-error";

const tripRouteSourceSelect = {
  id: true,
  status: true,
  version: true,
  driverId: true,
  plannedStartAt: true,
  createdAt: true,
  startAnchorType: true,
  startAnchorName: true,
  startAnchorAddress: true,
  startAnchorLat: true,
  startAnchorLng: true,
  endAnchorType: true,
  endAnchorName: true,
  endAnchorAddress: true,
  endAnchorLat: true,
  endAnchorLng: true,
  trailer: { select: { nominalVehicleCapacity: true } },
  stops: {
    orderBy: [{ sequence: "asc" as const }, { id: "asc" as const }],
    select: {
      id: true,
      sequence: true,
      name: true,
      address: true,
      city: true,
      state: true,
      postalCode: true,
      purpose: true,
      status: true,
      latitude: true,
      longitude: true,
    },
  },
  movements: {
    where: { removedAt: null },
    orderBy: { id: "asc" as const },
    select: {
      id: true,
      loadId: true,
      vehicleId: true,
      pickupStopId: true,
      deliveryStopId: true,
      capacityUnits: true,
      removedAt: true,
    },
  },
  tripLoads: {
    where: { removedAt: null },
    orderBy: [{ loadId: "asc" as const }, { id: "asc" as const }],
    select: {
      load: {
        select: {
          id: true,
          compensation: {
            select: {
              id: true,
              allocatedGrossCents: true,
              allocationStatus: true,
              updatedAt: true,
            },
          },
        },
      },
    },
  },
} satisfies Prisma.TripSelect;

type TripRouteSourceRow = Prisma.TripGetPayload<{
  select: typeof tripRouteSourceSelect;
}>;

export interface TripRouteSource {
  tripId: string;
  tripVersion: number;
  sourceFingerprint: string;
  status: TripStatus;
  points: TripRoutePoint[];
  allStopIds: string[];
  capacity: CapacityAnalysis;
  movements: TripMovementPlan[];
  nominalCapacity: number | null;
  grossCents: Cents | null;
  driverPayEnabled: boolean;
  policy: TripCompensationPolicyInput | null;
  compensationContext: {
    loadCount: number;
    vehicleCount: number;
    stopCount: number;
  };
}

function routeSourceFingerprint(
  source: Omit<TripRouteSource, "sourceFingerprint">,
  revisions: {
    loadCompensations: Array<{
      loadId: string;
      compensationId: string | null;
      allocationStatus: string | null;
      allocatedGrossCents: number | null;
      updatedAt: string | null;
    }>;
    driverPaySetting: {
      effectiveValue: boolean;
      rawValue: string | null;
      updatedAt: string | null;
    };
    policy: {
      id: string;
      effectiveFrom: string;
      effectiveTo: string | null;
      updatedAt: string;
    } | null;
  }
): string {
  return createHash("sha256")
    .update(JSON.stringify({ source, revisions }), "utf8")
    .digest("hex");
}

function finiteCoordinate(
  value: number | null,
  min: number,
  max: number
): number | null {
  return value != null && Number.isFinite(value) && value >= min && value <= max
    ? value
    : null;
}

function pointCoordinates(
  latitude: number | null,
  longitude: number | null
): Pick<TripRoutePoint, "latitude" | "longitude"> {
  const lat = finiteCoordinate(latitude, -90, 90);
  const lng = finiteCoordinate(longitude, -180, 180);
  return lat == null || lng == null
    ? { latitude: null, longitude: null }
    : { latitude: lat, longitude: lng };
}

function anchorPresent(
  type: string | null,
  name: string | null,
  address: string | null,
  latitude: number | null,
  longitude: number | null
): boolean {
  return Boolean(type || name || address || latitude != null || longitude != null);
}

function stopAddress(stop: TripRouteSourceRow["stops"][number]): string | null {
  const locality = [stop.city, stop.state, stop.postalCode].filter(Boolean).join(" ");
  const value = [stop.address, locality].filter(Boolean).join(", ").trim();
  return value || null;
}

function grossFrom(row: TripRouteSourceRow): Cents | null {
  const loads = row.tripLoads.map(({ load }) => ({
    id: load.id,
    compensation: load.compensation,
  }));
  if (loads.length === 0) return null;
  if (loads.some(({ compensation }) => compensation?.allocationStatus !== "Confirmed")) {
    return null;
  }
  return tripGrossCents(loads);
}

function routePoints(row: TripRouteSourceRow): TripRoutePoint[] {
  const loadIdsByStop = new Map<string, Set<string>>();
  for (const movement of row.movements) {
    for (const stopId of [movement.pickupStopId, movement.deliveryStopId]) {
      const loadIds = loadIdsByStop.get(stopId) ?? new Set<string>();
      loadIds.add(movement.loadId);
      loadIdsByStop.set(stopId, loadIds);
    }
  }
  const activeStops = row.stops.filter(
    ({ status }) => status !== "Cancelled" && status !== "Skipped"
  );
  const points: TripRoutePoint[] = [];
  if (anchorPresent(
    row.startAnchorType,
    row.startAnchorName,
    row.startAnchorAddress,
    row.startAnchorLat,
    row.startAnchorLng
  )) {
    points.push({
      id: `${row.id}:start-anchor`,
      kind: "start-anchor",
      sequence: 0,
      label: row.startAnchorName ?? row.startAnchorAddress ?? "Start anchor",
      address: row.startAnchorAddress,
      purpose: row.startAnchorType,
      ...pointCoordinates(row.startAnchorLat, row.startAnchorLng),
      loadIds: [],
    });
  }
  points.push(...activeStops.map((stop): TripRoutePoint => ({
    id: stop.id,
    kind: "stop",
    sequence: stop.sequence,
    label: stop.name,
    address: stopAddress(stop),
    purpose: stop.purpose,
    ...pointCoordinates(stop.latitude, stop.longitude),
    loadIds: [...(loadIdsByStop.get(stop.id) ?? [])].sort(),
  })));
  if (anchorPresent(
    row.endAnchorType,
    row.endAnchorName,
    row.endAnchorAddress,
    row.endAnchorLat,
    row.endAnchorLng
  )) {
    points.push({
      id: `${row.id}:end-anchor`,
      kind: "end-anchor",
      sequence: activeStops.length + 1,
      label: row.endAnchorName ?? row.endAnchorAddress ?? "End anchor",
      address: row.endAnchorAddress,
      purpose: row.endAnchorType,
      ...pointCoordinates(row.endAnchorLat, row.endAnchorLng),
      loadIds: [],
    });
  }
  return points;
}

export async function readTripRouteSourceTx(
  tx: Prisma.TransactionClient,
  orgId: string,
  tripId: string,
  expectedVersion: number
): Promise<TripRouteSource | null> {
  const [row, settings, driverPaySettingRevision] = await Promise.all([
    tx.trip.findFirst({
      where: { id: tripId, orgId },
      select: tripRouteSourceSelect,
    }),
    readTripSettingsTx(tx, orgId),
    tx.orgConfig.findUnique({
      where: {
        orgId_key: {
          orgId,
          key: TRIP_SETTING_KEYS.driverPayEnabled,
        },
      },
      select: { value: true, updatedAt: true },
    }),
  ]);
  if (!row) return null;
  if (row.version !== expectedVersion) {
    throw new TripRoutePlanError(
      "trip_route_stale",
      "This Trip changed while its route was loading. Refreshing the current plan."
    );
  }
  const policy =
    settings.driverPayEnabled && row.driverId
      ? await resolveTripCompensationPolicyTx(
          tx,
          orgId,
          row.driverId,
          row.plannedStartAt ?? row.createdAt
        )
      : null;
  const capacity = analyzeTripCapacity(
    row.stops.map((stop) => ({
      id: stop.id,
      sequence: stop.sequence,
      status: stop.status as "Planned" | "EnRoute" | "Arrived" | "Working" | "Departed" | "Skipped" | "Cancelled",
    })),
    row.movements,
    row.trailer?.nominalVehicleCapacity ?? null
  );
  const source: Omit<TripRouteSource, "sourceFingerprint"> = {
    tripId: row.id,
    tripVersion: row.version,
    status: row.status as TripStatus,
    points: routePoints(row),
    allStopIds: row.stops.map(({ id }) => id),
    capacity,
    movements: row.movements,
    nominalCapacity: row.trailer?.nominalVehicleCapacity ?? null,
    grossCents: grossFrom(row),
    driverPayEnabled: settings.driverPayEnabled,
    policy: policy?.input ?? null,
    compensationContext: {
      loadCount: row.tripLoads.length,
      vehicleCount: new Set(row.movements.map(({ vehicleId }) => vehicleId)).size,
      stopCount: row.stops.filter(({ status }) => status !== "Cancelled").length,
    },
  };
  return {
    ...source,
    sourceFingerprint: routeSourceFingerprint(source, {
      loadCompensations: row.tripLoads.map(({ load }) => ({
        loadId: load.id,
        compensationId: load.compensation?.id ?? null,
        allocationStatus: load.compensation?.allocationStatus ?? null,
        allocatedGrossCents: load.compensation?.allocatedGrossCents ?? null,
        updatedAt: load.compensation?.updatedAt.toISOString() ?? null,
      })),
      driverPaySetting: {
        effectiveValue: settings.driverPayEnabled,
        rawValue: driverPaySettingRevision?.value ?? null,
        updatedAt: driverPaySettingRevision?.updatedAt.toISOString() ?? null,
      },
      policy: policy
        ? {
            id: policy.row.id,
            effectiveFrom: policy.row.effectiveFrom.toISOString(),
            effectiveTo: policy.row.effectiveTo?.toISOString() ?? null,
            updatedAt: policy.row.updatedAt.toISOString(),
          }
        : null,
    }),
  };
}

/**
 * Re-read the exact paid-route substrate after provider IO. Trip.version is
 * necessary but insufficient: load allocation and pay policy/settings can
 * change independently of the Trip aggregate version.
 */
export async function revalidateTripRouteSourceTx(
  tx: Prisma.TransactionClient,
  orgId: string,
  tripId: string,
  expected: Pick<TripRouteSource, "tripVersion" | "sourceFingerprint">
): Promise<TripRouteSource | null> {
  const current = await readTripRouteSourceTx(
    tx,
    orgId,
    tripId,
    expected.tripVersion
  );
  if (current && current.sourceFingerprint !== expected.sourceFingerprint) {
    throw new TripRoutePlanError(
      "trip_route_stale",
      "This Trip's route or economics changed while its route was loading. Refreshing the current plan."
    );
  }
  return current;
}

function incompletePlan(
  source: TripRouteSource,
  missingPoints: TripRouteMissingPoint[],
  reason: TripRouteIncomplete["reason"]
): TripRouteIncomplete {
  return {
    status: "incomplete",
    tripId: source.tripId,
    tripVersion: source.tripVersion,
    sourceFingerprint: source.sourceFingerprint,
    points: source.points,
    missingPoints,
    reason,
    map: { publicToken: publicMapboxToken(), styleUrl: MAPBOX_STYLE_URL },
  };
}

export function routableTripRoutePoints(source: TripRouteSource):
  | { points: RoutableTripRoutePoint[] }
  | { incomplete: TripRouteIncomplete } {
  const missingPoints = source.points.flatMap((point): TripRouteMissingPoint[] =>
    point.latitude == null || point.longitude == null
      ? [{
          id: point.id,
          label: point.label,
          kind: point.kind,
          loadIds: point.loadIds,
          reason: "coordinates_missing",
        }]
      : []
  );
  if (missingPoints.length > 0) {
    return { incomplete: incompletePlan(source, missingPoints, "coordinates_missing") };
  }
  const points = source.points as RoutableTripRoutePoint[];
  if (points.length < 2) {
    return { incomplete: incompletePlan(source, [], "not_enough_points") };
  }
  return { points };
}

function payProjection(
  source: TripRouteSource,
  totalMiles: number
): {
  driverPayCents: Cents | null;
  contributionCents: Cents | null;
  payBasis: TripCompensationPolicyInput["basis"] | null;
  unavailableReason: string | null;
} {
  if (source.grossCents == null) {
    return {
      driverPayCents: null,
      contributionCents: null,
      payBasis: source.policy?.basis ?? null,
      unavailableReason: "Allocate every load before calculating Trip yield.",
    };
  }
  if (!source.driverPayEnabled) {
    return {
      driverPayCents: null,
      contributionCents: null,
      payBasis: null,
      unavailableReason: "Trip pay estimates are not enabled for this organization.",
    };
  }
  if (!source.policy) {
    return {
      driverPayCents: null,
      contributionCents: null,
      payBasis: null,
      unavailableReason: "Add a Trip pay policy for this driver to calculate contribution.",
    };
  }
  try {
    const calculation = calculateTripCompensation(source.policy, {
      grossBasisCents: source.grossCents,
      loadCount: source.compensationContext.loadCount,
      vehicleCount: source.compensationContext.vehicleCount,
      mileageBasisMiles: totalMiles,
      stopCount: source.compensationContext.stopCount,
    });
    return {
      driverPayCents: calculation.driverPayCents,
      contributionCents: calculation.contributionCents,
      payBasis: calculation.basis,
      unavailableReason: null,
    };
  } catch (error) {
    if (!(error instanceof TripCompensationError)) throw error;
    return {
      driverPayCents: null,
      contributionCents: null,
      payBasis: source.policy.basis,
      unavailableReason:
        error.code === "manual_pay_missing"
          ? "Manual Trip pay is entered during closeout."
          : "The driver pay policy needs attention before contribution can be calculated.",
    };
  }
}

export async function calculateTripRoutePlan(
  source: TripRouteSource,
  fetcher: typeof fetch = fetch,
  requestSignal?: AbortSignal
): Promise<TripRoutePlan> {
  const routable = routableTripRoutePoints(source);
  if ("incomplete" in routable) return routable.incomplete;
  return calculateRoutableTripRoutePlan(
    source,
    routable.points,
    source.capacity,
    fetcher,
    requestSignal
  );
}

export async function calculateRoutableTripRoutePlan(
  source: TripRouteSource,
  points: readonly RoutableTripRoutePoint[],
  capacity: CapacityAnalysis,
  fetcher: typeof fetch = fetch,
  requestSignal?: AbortSignal
): Promise<Extract<TripRoutePlan, { status: "ready" }>> {
  const routedLegs = await mapboxDirections(points, fetcher, requestSignal);
  const analyzed = analyzeRoutedTrip(routedLegs, capacity);
  const pay = payProjection(source, analyzed.metrics.totalMiles);
  return {
    status: "ready",
    tripId: source.tripId,
    tripVersion: source.tripVersion,
    sourceFingerprint: source.sourceFingerprint,
    provider: "mapbox",
    profile: MAPBOX_PROFILE,
    generatedAt: new Date().toISOString(),
    points: [...points],
    missingPoints: [],
    legs: analyzed.legs,
    metrics: analyzed.metrics,
    economics: routeEconomicsProjection({
      grossCents: source.grossCents,
      projectedDriverPayCents: pay.driverPayCents,
      projectedContributionCents: pay.contributionCents,
      payBasis: pay.payBasis,
      unavailableReason: pay.unavailableReason,
      totalDistanceMeters: analyzed.metrics.totalDistanceMeters,
    }),
    map: { publicToken: publicMapboxToken(), styleUrl: MAPBOX_STYLE_URL },
  };
}
