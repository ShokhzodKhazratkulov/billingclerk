import "server-only";

import {
  MAX_MOBILE_TRIP_ROUTE_COORDINATES,
  MAX_MOBILE_TRIP_ROUTE_LINES,
  type MobileTripRouteGeometry,
  type MobileTripRouteLine,
} from "./trip-route-contract";
import { MOBILE_TRIP_WORK_STATUSES } from "./trip-work-contract";
import type { TripRoutePlan } from "../trips/route-plan";
import {
  readTripRouteSourceTx,
  TripRoutePlanError,
  type TripRouteSource,
} from "../trips/route-plan-server";
import { withOrg } from "../with-org";

export interface MobileTripRouteActor {
  orgId: string;
  driverId: string;
}

interface MobileTripRouteIdentity extends MobileTripRouteActor {
  tripId: string;
  expectedVersion: number;
}

const currentAssignmentWhere = (identity: MobileTripRouteIdentity) => ({
  id: identity.tripId,
  orgId: identity.orgId,
  driverId: identity.driverId,
  status: { in: [...MOBILE_TRIP_WORK_STATUSES] },
});

/**
 * Resolve routing input only after proving the Trip is current work for this
 * exact driver. Wrong tenant/driver/terminal Trips are indistinguishable from
 * absent rows; version drift is a typed refresh condition.
 */
export async function readAssignedMobileTripRouteSource(
  identity: MobileTripRouteIdentity
): Promise<TripRouteSource | null> {
  return withOrg(
    identity.orgId,
    async (tx) => {
      const assignment = await tx.trip.findFirst({
        where: currentAssignmentWhere(identity),
        select: { version: true },
      });
      if (!assignment) return null;
      if (assignment.version !== identity.expectedVersion) {
        throw new TripRoutePlanError(
          "trip_route_stale",
          "This Trip changed while its route was loading. Refresh the current Trip."
        );
      }
      return readTripRouteSourceTx(
        tx,
        identity.orgId,
        identity.tripId,
        identity.expectedVersion
      );
    },
    { isolationLevel: "RepeatableRead" }
  );
}

/** Reauthorize after paid provider work so reassignment cannot race delivery. */
export async function mobileTripRouteAssignmentIsCurrent(
  identity: MobileTripRouteIdentity
): Promise<boolean> {
  return withOrg(identity.orgId, async (tx) => {
    const current = await tx.trip.findFirst({
      where: {
        ...currentAssignmentWhere(identity),
        version: identity.expectedVersion,
      },
      select: { id: true },
    });
    return current !== null;
  });
}

function mobileLine(
  leg: Extract<TripRoutePlan, { status: "ready" }>["legs"][number]
): MobileTripRouteLine {
  return {
    id: `${leg.from.id}:${leg.to.id}`,
    fromPointId: leg.from.id,
    toPointId: leg.to.id,
    coordinates: leg.geometry.map(([longitude, latitude]) => [
      longitude,
      latitude,
    ]),
  };
}

/** Strip office economics and browser token by positive projection. */
export function projectMobileTripRoute(
  plan: TripRoutePlan
): MobileTripRouteGeometry {
  if (plan.status === "incomplete") {
    return {
      status: "incomplete",
      tripId: plan.tripId,
      tripVersion: plan.tripVersion,
      reason: plan.reason,
      missingPointIds: plan.missingPoints.map(({ id }) => id),
    };
  }
  if (plan.legs.length > MAX_MOBILE_TRIP_ROUTE_LINES) {
    throw new TripRoutePlanError(
      "mapbox_invalid_response",
      "The route is too detailed for the mobile Trip map."
    );
  }
  let coordinateCount = 0;
  const lines = plan.legs.map((leg) => {
    coordinateCount += leg.geometry.length;
    if (coordinateCount > MAX_MOBILE_TRIP_ROUTE_COORDINATES) {
      throw new TripRoutePlanError(
        "mapbox_invalid_response",
        "The route is too detailed for the mobile Trip map."
      );
    }
    return mobileLine(leg);
  });
  return {
    status: "ready",
    tripId: plan.tripId,
    tripVersion: plan.tripVersion,
    provider: "mapbox",
    generatedAt: plan.generatedAt,
    lines,
  };
}
