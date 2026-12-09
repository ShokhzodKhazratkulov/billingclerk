/**
 * Pure Trip analytics. Money stays integer cents and every source is explicit:
 * live Trip gross comes from active LoadCompensation rows; contribution and
 * equipment margin come only from a reconciled Confirmed TripCompensation.
 */
import {
  contributionCents,
  MoneyError,
  roundCents,
  type Cents,
} from "@/lib/money";
import { tripGrossCents } from "./economics";
import { ACTIVE_TRIP_STATUSES } from "./vocabulary";

export interface TripAnalyticsLoadSource {
  id: string;
  vehicleCount: number;
  compensation: {
    allocatedGrossCents: Cents;
    allocationStatus: string;
  } | null;
}

export interface TripAnalyticsStopSource {
  purpose: string | null;
  appointmentStart: Date | null;
  appointmentEnd: Date | null;
  actualArrivalAt: Date | null;
  actualDepartureAt: Date | null;
}

export interface TripAnalyticsCompensationSource {
  grossBasisCents: Cents;
  driverPayCents: Cents;
  contributionCents: Cents;
}

export interface TripAnalyticsSource {
  id: string;
  status: string;
  settledOnSettlementId: string | null;
  truck: { id: string; label: string } | null;
  trailer: { id: string; label: string } | null;
  loads: TripAnalyticsLoadSource[];
  movements: readonly { loadId: string; vehicleId: string }[];
  stops: TripAnalyticsStopSource[];
  confirmedCompensation: TripAnalyticsCompensationSource | null;
}

export interface TripOnTimeMetric {
  onTimeCount: number;
  measuredCount: number;
  commitmentCount: number;
  rateBps: number | null;
}

export interface TripEquipmentMetric {
  id: string | null;
  label: string;
  tripCount: number;
  confirmedTripCount: number;
  grossCents: Cents;
  driverPayCents: Cents | null;
  contributionCents: Cents | null;
  contributionMarginBps: number | null;
}

export interface TripAnalyticsSummary {
  scope: {
    tripCount: number;
    activeTripCount: number;
    completedTripCount: number;
    confirmedTripCount: number;
    loadCount: number;
    vehicleCount: number;
    vehicleEligibleTripCount: number;
    vehicleCoveredTripCount: number;
  };
  money: {
    tripGrossCents: Cents;
    confirmedTripPayCents: Cents | null;
    confirmedContributionCents: Cents | null;
    grossPerLoadCents: Cents | null;
    grossPerVehicleCents: Cents | null;
  };
  service: {
    averageDwellMinutes: number | null;
    dwellMeasuredStopCount: number;
    departedStopCount: number;
    pickup: TripOnTimeMetric;
    delivery: TripOnTimeMetric;
  };
  workflow: {
    awaitingCloseCount: number;
    awaitingSettlementCount: number;
  };
  equipment: {
    trucks: TripEquipmentMetric[];
    trailers: TripEquipmentMetric[];
  };
}

export class TripAnalyticsDataError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TripAnalyticsDataError";
  }
}

function addCents(total: Cents, value: Cents, label: string): Cents {
  if (!Number.isSafeInteger(total) || !Number.isSafeInteger(value)) {
    throw new MoneyError(`Trip analytics ${label} must use safe integer cents`);
  }
  const next = total + value;
  if (!Number.isSafeInteger(next)) {
    throw new MoneyError(`Trip analytics ${label} exceeds safe integer cents`);
  }
  return next;
}

function onTimeMetric(
  stops: readonly TripAnalyticsStopSource[],
  purpose: "Pickup" | "Delivery"
): TripOnTimeMetric {
  let commitmentCount = 0;
  let measuredCount = 0;
  let onTimeCount = 0;
  for (const stop of stops) {
    if (stop.purpose !== purpose) continue;
    const commitment = stop.appointmentEnd ?? stop.appointmentStart;
    if (!commitment) continue;
    commitmentCount += 1;
    if (!stop.actualArrivalAt) continue;
    measuredCount += 1;
    if (stop.actualArrivalAt.getTime() <= commitment.getTime()) onTimeCount += 1;
  }
  return {
    onTimeCount,
    measuredCount,
    commitmentCount,
    rateBps: measuredCount === 0 ? null : Math.round((onTimeCount * 10_000) / measuredCount),
  };
}

interface MutableEquipmentMetric {
  id: string | null;
  label: string;
  tripCount: number;
  confirmedTripCount: number;
  grossCents: Cents;
  driverPayCents: Cents;
  contributionCents: Cents;
}

function addEquipment(
  groups: Map<string, MutableEquipmentMetric>,
  asset: { id: string; label: string } | null,
  emptyLabel: string,
  grossCents: Cents,
  compensation: TripAnalyticsCompensationSource | null
): void {
  const key = asset?.id ?? `unassigned:${emptyLabel}`;
  const current = groups.get(key);
  if (!current) {
    groups.set(key, {
      id: asset?.id ?? null,
      label: asset?.label ?? emptyLabel,
      tripCount: 1,
      confirmedTripCount: compensation ? 1 : 0,
      grossCents,
      driverPayCents: compensation?.driverPayCents ?? 0,
      contributionCents: compensation?.contributionCents ?? 0,
    });
    return;
  }
  current.tripCount += 1;
  current.grossCents = addCents(current.grossCents, grossCents, "equipment gross");
  if (compensation) {
    current.confirmedTripCount += 1;
    current.driverPayCents = addCents(current.driverPayCents, compensation.driverPayCents, "equipment pay");
    current.contributionCents = addCents(
      current.contributionCents,
      compensation.contributionCents,
      "equipment contribution"
    );
  }
}

function finalizeEquipment(groups: Map<string, MutableEquipmentMetric>): TripEquipmentMetric[] {
  return [...groups.values()]
    .map((row) => {
      const complete = row.confirmedTripCount === row.tripCount;
      return {
        ...row,
        driverPayCents: complete ? row.driverPayCents : null,
        contributionCents: complete ? row.contributionCents : null,
        contributionMarginBps: !complete || row.grossCents === 0
          ? null
          : Math.round((row.contributionCents * 10_000) / row.grossCents),
      };
    })
    .sort((a, b) => b.grossCents - a.grossCents || a.label.localeCompare(b.label));
}

/** Build one honest summary over the selected Trip rows. */
export function summarizeTripAnalytics(
  rows: readonly TripAnalyticsSource[]
): TripAnalyticsSummary {
  let tripGrossTotal = 0;
  let confirmedTripPayTotal = 0;
  let confirmedContributionTotal = 0;
  let confirmedTripCount = 0;
  let loadCount = 0;
  let vehicleCount = 0;
  let vehicleEligibleTripCount = 0;
  let vehicleCoveredTripCount = 0;
  let dwellTotalMs = 0;
  let dwellMeasuredStopCount = 0;
  let departedStopCount = 0;
  const allStops: TripAnalyticsStopSource[] = [];
  const trucks = new Map<string, MutableEquipmentMetric>();
  const trailers = new Map<string, MutableEquipmentMetric>();

  for (const row of rows) {
    const grossCents = tripGrossCents(row.loads);
    tripGrossTotal = addCents(tripGrossTotal, grossCents, "gross");
    loadCount += row.loads.length;
    const activeLoadIds = new Set(row.loads.map((load) => load.id));
    const vehiclesByLoad = new Map<string, Set<string>>();
    const tripVehicleIds = new Set<string>();
    let movementOutsideActiveLoad = false;
    for (const movement of row.movements) {
      if (!activeLoadIds.has(movement.loadId)) {
        movementOutsideActiveLoad = true;
        continue;
      }
      tripVehicleIds.add(movement.vehicleId);
      const loadVehicles = vehiclesByLoad.get(movement.loadId) ?? new Set<string>();
      loadVehicles.add(movement.vehicleId);
      vehiclesByLoad.set(movement.loadId, loadVehicles);
    }
    let expectedVehicleCount = 0;
    for (const load of row.loads) {
      if (!Number.isSafeInteger(load.vehicleCount) || load.vehicleCount <= 0) {
        throw new TripAnalyticsDataError(
          `Trip ${row.id} Load ${load.id} has an invalid declared vehicle count`
        );
      }
      expectedVehicleCount += load.vehicleCount;
    }
    const tripVehicleCount = tripVehicleIds.size;
    vehicleCount += tripVehicleCount;
    if (row.loads.length > 0) {
      vehicleEligibleTripCount += 1;
      const fullyCovered =
        !movementOutsideActiveLoad &&
        tripVehicleCount === expectedVehicleCount &&
        row.loads.every(
          (load) => (vehiclesByLoad.get(load.id)?.size ?? 0) === load.vehicleCount
        );
      if (fullyCovered) vehicleCoveredTripCount += 1;
    }
    allStops.push(...row.stops);

    for (const stop of row.stops) {
      if (!stop.actualDepartureAt) continue;
      departedStopCount += 1;
      if (!stop.actualArrivalAt) continue;
      const dwellMs = stop.actualDepartureAt.getTime() - stop.actualArrivalAt.getTime();
      if (!Number.isFinite(dwellMs) || dwellMs < 0) {
        throw new TripAnalyticsDataError(`Trip ${row.id} has an invalid stop dwell interval`);
      }
      dwellTotalMs += dwellMs;
      dwellMeasuredStopCount += 1;
    }

    const compensation = row.confirmedCompensation;
    if (compensation) {
      const calculatedContribution = contributionCents(
        compensation.grossBasisCents,
        compensation.driverPayCents
      );
      if (
        compensation.grossBasisCents !== grossCents ||
        compensation.contributionCents !== calculatedContribution
      ) {
        throw new MoneyError(`Trip analytics compensation does not reconcile for Trip ${row.id}`);
      }
      confirmedTripCount += 1;
      confirmedTripPayTotal = addCents(
        confirmedTripPayTotal,
        compensation.driverPayCents,
        "confirmed pay"
      );
      confirmedContributionTotal = addCents(
        confirmedContributionTotal,
        compensation.contributionCents,
        "confirmed contribution"
      );
    }
    addEquipment(trucks, row.truck, "Unassigned truck", grossCents, compensation);
    addEquipment(trailers, row.trailer, "Unassigned trailer", grossCents, compensation);
  }

  return {
    scope: {
      tripCount: rows.length,
      activeTripCount: rows.filter((row) =>
        ACTIVE_TRIP_STATUSES.some((status) => status === row.status)
      ).length,
      completedTripCount: rows.filter((row) => row.status === "Completed").length,
      confirmedTripCount,
      loadCount,
      vehicleCount,
      vehicleEligibleTripCount,
      vehicleCoveredTripCount,
    },
    money: {
      tripGrossCents: tripGrossTotal,
      confirmedTripPayCents: confirmedTripCount === 0 ? null : confirmedTripPayTotal,
      confirmedContributionCents: confirmedTripCount === 0 ? null : confirmedContributionTotal,
      grossPerLoadCents: loadCount === 0 ? null : roundCents(tripGrossTotal / loadCount),
      grossPerVehicleCents:
        vehicleCount === 0 || vehicleCoveredTripCount !== vehicleEligibleTripCount
          ? null
          : roundCents(tripGrossTotal / vehicleCount),
    },
    service: {
      averageDwellMinutes: dwellMeasuredStopCount === 0
        ? null
        : Math.round(dwellTotalMs / dwellMeasuredStopCount / 60_000),
      dwellMeasuredStopCount,
      departedStopCount,
      pickup: onTimeMetric(allStops, "Pickup"),
      delivery: onTimeMetric(allStops, "Delivery"),
    },
    workflow: {
      awaitingCloseCount: rows.filter((row) => row.status === "AllDelivered").length,
      awaitingSettlementCount: rows.filter((row) =>
        row.status === "Completed" && row.settledOnSettlementId === null
      ).length,
    },
    equipment: {
      trucks: finalizeEquipment(trucks),
      trailers: finalizeEquipment(trailers),
    },
  };
}
