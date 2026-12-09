import {
  METERS_PER_MILE,
  type TripRouteLoadState,
  type TripRouteReady,
} from "@/lib/trips/route-plan";
import type {
  CapacityAnalysis,
  TripStopSummary,
} from "@/lib/trips/types";

export const MAX_VISIBLE_TRAILER_SPOTS = 12;

export interface TripCapacitySegment {
  key: string;
  state: TripRouteLoadState;
  distanceSharePercent: number;
  accessibleLabel: string;
}

export interface TripCapacitySlot {
  number: number;
  accessibleLabel: string;
  segments: TripCapacitySegment[];
}

export interface TripCapacityLegDetail {
  key: string;
  routeLabel: string;
  distanceLabel: string;
  state: TripRouteLoadState;
  stateLabel: string;
  onboardLabel: string;
}

export interface TripCapacityDecision {
  presentationBasis: "road_distance" | "stop_sequence";
  nominalCapacity: number;
  visibleCapacity: number;
  hiddenCapacity: number;
  peakUsed: number | null;
  openAtPeak: number | null;
  overCapacityBy: number | null;
  routeUtilizationPercent: number | null;
  emptySlotMiles: number | null;
  slots: TripCapacitySlot[];
  legs: TripCapacityLegDetail[];
}

/**
 * Why no capacity chart can be drawn, in the dispatcher's language.
 *
 * `buildTripCapacityDecision`/`buildTripCapacityFallback` return `null` for
 * several legitimate reasons (no trailer assigned, an unusable rating, no routed
 * miles, fewer than two stops). The panel used to render that `null` as
 * NOTHING — on a Trip created through the trailer-optional shell flow the whole
 * "one-glance trailer capacity" module simply vanished with no explanation, and
 * the dispatcher only met the problem at Mark-Ready time. Every outcome now has
 * text; no capacity state may render as nothing.
 */
export interface TripCapacityNotice {
  headline: string;
  detail: string;
}

/**
 * Keyed by the authoritative `CapacityAnalysis["capacityStatus"]` union, so a
 * new capacity status cannot be added without giving it words (tsc fails first).
 */
export const TRIP_CAPACITY_STATUS_NOTICE: Record<
  CapacityAnalysis["capacityStatus"],
  TripCapacityNotice
> = {
  skipped: {
    headline: "Trailer capacity is not measured on this Trip",
    detail:
      "No trailer with a rated vehicle capacity is assigned, so Haulspan will not guess how many spots are used. Assign a trailer to see peak use, open spots, and empty exposure.",
  },
  invalid: {
    headline: "Trailer capacity cannot be trusted yet",
    detail:
      "The stop or movement plan has structural problems, so onboard counts would be misleading. Resolve the flagged stops and vehicle movements, then re-check capacity.",
  },
  exceeded: {
    headline: "Trailer capacity is exceeded on this Trip",
    detail:
      "Onboard vehicles pass the trailer's rated capacity. The spot-by-spot chart needs at least two active stops to show where it happens.",
  },
  within: {
    headline: "Trailer capacity is within the trailer's rating",
    detail:
      "Nothing planned so far passes the trailer's rated capacity. The spot-by-spot chart appears once this Trip has at least two active stops.",
  },
};

/** Explains a routed plan that still cannot produce a capacity chart. */
export function tripCapacityPlanNotice(plan: TripRouteReady): TripCapacityNotice {
  const nominalCapacity = plan.metrics.nominalCapacity;
  if (nominalCapacity == null) return TRIP_CAPACITY_STATUS_NOTICE.skipped;
  if (nominalCapacity <= 0) return TRIP_CAPACITY_STATUS_NOTICE.invalid;
  return {
    headline: "Trailer capacity has no measured distance to chart",
    detail:
      "This route reports zero road miles, so spot-by-spot exposure cannot be drawn. Confirm the stop addresses and refresh the route.",
  };
}

/** Explains an onboard analysis that still cannot produce a capacity chart. */
export function tripCapacityAnalysisNotice(
  capacity: CapacityAnalysis
): TripCapacityNotice {
  const nominalCapacity = capacity.nominalCapacity;
  if (nominalCapacity == null) return TRIP_CAPACITY_STATUS_NOTICE.skipped;
  if (nominalCapacity <= 0) return TRIP_CAPACITY_STATUS_NOTICE.invalid;
  // A rated trailer with a usable status left only one way to reach here: the
  // Trip does not yet have the two active stops a chart needs.
  return TRIP_CAPACITY_STATUS_NOTICE[capacity.capacityStatus];
}

function distanceLabel(meters: number): string {
  const value = meters / METERS_PER_MILE;
  return `${value.toLocaleString("en-US", {
    maximumFractionDigits: value < 100 ? 1 : 0,
  })} mi`;
}

function legStateLabel(state: TripRouteLoadState): string {
  if (state === "loaded") return "Loaded";
  if (state === "empty") return "Empty";
  return "Unknown";
}

export function buildTripCapacityDecision(
  plan: TripRouteReady
): TripCapacityDecision | null {
  const nominalCapacity = plan.metrics.nominalCapacity;
  if (
    nominalCapacity == null ||
    nominalCapacity <= 0 ||
    plan.metrics.totalDistanceMeters <= 0
  ) return null;

  const visibleCapacity = Math.min(
    nominalCapacity,
    MAX_VISIBLE_TRAILER_SPOTS
  );
  const coverageComplete =
    plan.legs.length > 0 &&
    plan.legs.every(({ onboardUnits }) => onboardUnits != null);
  const peakUsed = coverageComplete
    ? plan.legs.reduce(
        (peak, { onboardUnits }) => Math.max(peak, onboardUnits ?? peak),
        0
      )
    : null;
  const overCapacityBy = peakUsed == null
    ? null
    : Math.max(0, peakUsed - nominalCapacity);
  const openAtPeak = peakUsed == null
    ? null
    : Math.max(0, nominalCapacity - peakUsed);

  const slots = Array.from({ length: visibleCapacity }, (_, slotIndex) => {
    const number = slotIndex + 1;
    const segments = plan.legs.map((leg): TripCapacitySegment => {
      const state: TripRouteLoadState = leg.onboardUnits == null
        ? "unknown"
        : leg.onboardUnits > slotIndex
          ? "loaded"
          : "empty";
      const routeLabel = `${leg.from.label} to ${leg.to.label}`;
      const accessibleState = state === "unknown"
        ? "unknown; movement coverage missing"
        : state === "loaded"
          ? `loaded; ${leg.onboardUnits} onboard`
          : `empty; ${leg.onboardUnits} onboard`;
      return {
        key: `${slotIndex}-${leg.index}`,
        state,
        distanceSharePercent:
          (leg.distanceMeters / plan.metrics.totalDistanceMeters) * 100,
        accessibleLabel: `${routeLabel}, ${distanceLabel(leg.distanceMeters)}: ${accessibleState}`,
      };
    });
    return {
      number,
      accessibleLabel: `Trailer spot ${number}. ${segments.map(({ accessibleLabel }) => accessibleLabel).join(". ")}`,
      segments,
    };
  });

  return {
    presentationBasis: "road_distance",
    nominalCapacity,
    visibleCapacity,
    hiddenCapacity: nominalCapacity - visibleCapacity,
    peakUsed,
    openAtPeak,
    overCapacityBy,
    routeUtilizationPercent: plan.metrics.capacityUtilizationBps == null
      ? null
      : plan.metrics.capacityUtilizationBps / 100,
    emptySlotMiles: plan.metrics.emptySlotMeterUnits == null
      ? null
      : Math.round(plan.metrics.emptySlotMeterUnits / METERS_PER_MILE),
    slots,
    legs: plan.legs.map((leg) => ({
      key: `leg-${leg.index}`,
      routeLabel: `${leg.from.label} → ${leg.to.label}`,
      distanceLabel: distanceLabel(leg.distanceMeters),
      state: leg.loadState,
      stateLabel: legStateLabel(leg.loadState),
      onboardLabel: leg.onboardUnits == null
        ? "Movement coverage missing"
        : `${leg.onboardUnits} onboard`,
    })),
  };
}

/**
 * Preserve authoritative onboard/capacity truth when paid road routing is
 * unavailable. Segment widths are intentionally uniform: without Directions
 * miles, stop order is known but road-distance exposure is not.
 */
export function buildTripCapacityFallback(
  capacity: CapacityAnalysis,
  stops: readonly TripStopSummary[]
): TripCapacityDecision | null {
  const nominalCapacity = capacity.nominalCapacity;
  if (nominalCapacity == null || nominalCapacity <= 0 || stops.length < 2) {
    return null;
  }

  const orderedStops = [...stops].sort(
    (left, right) => left.sequence - right.sequence || left.id.localeCompare(right.id)
  );
  const timelineByStop = new Map(
    capacity.timeline.map((point) => [point.stopId, point] as const)
  );
  const coverageComplete =
    capacity.capacityStatus !== "invalid" &&
    capacity.timeline.length === orderedStops.length &&
    orderedStops.every((stop) => {
      const onboard = timelineByStop.get(stop.id)?.onboardAfter;
      return onboard != null && Number.isSafeInteger(onboard) && onboard >= 0;
    });
  const peakUsed = coverageComplete ? capacity.peakOnboard : null;
  const overCapacityBy = peakUsed == null
    ? null
    : Math.max(0, peakUsed - nominalCapacity);
  const openAtPeak = peakUsed == null
    ? null
    : Math.max(0, nominalCapacity - peakUsed);
  const visibleCapacity = Math.min(nominalCapacity, MAX_VISIBLE_TRAILER_SPOTS);
  const stopLegs = orderedStops.slice(0, -1).map((from, index) => ({
    index,
    from,
    to: orderedStops[index + 1],
    onboardUnits: coverageComplete
      ? (timelineByStop.get(from.id)?.onboardAfter ?? null)
      : null,
  }));
  const segmentShare = 100 / stopLegs.length;

  const slots = Array.from({ length: visibleCapacity }, (_, slotIndex) => {
    const number = slotIndex + 1;
    const segments = stopLegs.map((leg): TripCapacitySegment => {
      const state: TripRouteLoadState = leg.onboardUnits == null
        ? "unknown"
        : leg.onboardUnits > slotIndex
          ? "loaded"
          : "empty";
      const routeLabel = `${leg.from.name} to ${leg.to.name}`;
      const accessibleState = state === "unknown"
        ? "unknown; movement coverage missing"
        : state === "loaded"
          ? `loaded; ${leg.onboardUnits} onboard`
          : `empty; ${leg.onboardUnits} onboard`;
      return {
        key: `${slotIndex}-${leg.index}`,
        state,
        distanceSharePercent: segmentShare,
        accessibleLabel: `${routeLabel}: ${accessibleState}; road miles unavailable`,
      };
    });
    return {
      number,
      accessibleLabel: `Trailer spot ${number}. ${segments.map(({ accessibleLabel }) => accessibleLabel).join(". ")}`,
      segments,
    };
  });

  return {
    presentationBasis: "stop_sequence",
    nominalCapacity,
    visibleCapacity,
    hiddenCapacity: nominalCapacity - visibleCapacity,
    peakUsed,
    openAtPeak,
    overCapacityBy,
    routeUtilizationPercent: null,
    emptySlotMiles: null,
    slots,
    legs: stopLegs.map((leg) => {
      const state: TripRouteLoadState = leg.onboardUnits == null
        ? "unknown"
        : leg.onboardUnits === 0
          ? "empty"
          : "loaded";
      return {
        key: `leg-${leg.index}`,
        routeLabel: `${leg.from.name} → ${leg.to.name}`,
        distanceLabel: "Road miles unavailable",
        state,
        stateLabel: legStateLabel(state),
        onboardLabel: leg.onboardUnits == null
          ? "Movement coverage missing"
          : `${leg.onboardUnits} onboard`,
      };
    }),
  };
}
