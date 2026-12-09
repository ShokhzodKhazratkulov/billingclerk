import "server-only";

import type { Prisma } from "@prisma/client";
import { parseTripSettlementSnapshot } from "./settlement-trip";
import {
  tripCompensationStatementDisplay,
  type StatementTripInput,
} from "./statement-trip";

interface StatementTripLineSource {
  kind: string;
  tripId: string | null;
  amountCents: number;
  sourceSnapshot: unknown;
}

export class StatementTripSnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StatementTripSnapshotError";
  }
}

function frozenSnapshot(line: StatementTripLineSource) {
  const snapshot = parseTripSettlementSnapshot(line.sourceSnapshot);
  if (!snapshot || line.kind !== "trip" || !line.tripId) {
    throw new StatementTripSnapshotError(
      "Trip settlement line is missing its frozen compensation source"
    );
  }
  if (snapshot.driverPayCents !== line.amountCents) {
    throw new StatementTripSnapshotError(
      `Trip ${snapshot.tripNumber} earning no longer matches its frozen compensation`
    );
  }
  const calculation = snapshot.calculationSnapshot as Record<string, unknown>;
  const frozenCalculation = calculation.calculation;
  if (
    !frozenCalculation ||
    typeof frozenCalculation !== "object" ||
    Array.isArray(frozenCalculation)
  ) {
    throw new StatementTripSnapshotError(
      `Trip ${snapshot.tripNumber} has no frozen pay calculation`
    );
  }
  const money = frozenCalculation as Record<string, unknown>;
  if (
    money.grossBasisCents !== snapshot.grossBasisCents ||
    money.driverPayCents !== snapshot.driverPayCents ||
    money.contributionCents !== snapshot.contributionCents
  ) {
    throw new StatementTripSnapshotError(
      `Trip ${snapshot.tripNumber} compensation snapshot does not reconcile`
    );
  }
  const display = tripCompensationStatementDisplay(snapshot.calculationSnapshot);
  if (!display) {
    throw new StatementTripSnapshotError(
      `Trip ${snapshot.tripNumber} has an invalid frozen pay basis`
    );
  }
  return { snapshot, display };
}

/** Exact frozen Trip gross for YTD. Never substitutes driver pay for gross. */
export function frozenTripGrossCents(line: StatementTripLineSource): number {
  return frozenSnapshot(line).snapshot.grossBasisCents;
}

/** Build presentation rows without consulting mutable compensation policy rows. */
export async function readStatementTripInputsTx(
  tx: Prisma.TransactionClient,
  orgId: string,
  lines: readonly StatementTripLineSource[]
): Promise<StatementTripInput[]> {
  if (lines.length === 0) return [];
  const parsed = lines.map((line) => ({ line, ...frozenSnapshot(line) }));
  const tripIds = parsed.map(({ line }) => line.tripId!);
  const loadIds = [...new Set(parsed.flatMap(({ snapshot }) =>
    snapshot.loads.map(({ loadId }) => loadId)
  ))];
  const [trips, loads] = await Promise.all([
    tx.trip.findMany({
      where: { orgId, id: { in: tripIds } },
      select: {
        id: true,
        stops: {
          select: { purpose: true },
          orderBy: { sequence: "asc" },
        },
      },
    }),
    tx.load.findMany({
      where: { orgId, id: { in: loadIds } },
      select: { id: true, loadNumber: true, customerName: true },
    }),
  ]);
  const tripById = new Map(trips.map((trip) => [trip.id, trip]));
  const loadById = new Map(loads.map((load) => [load.id, load]));

  return parsed.map(({ line, snapshot, display }) => {
    const trip = tripById.get(line.tripId!);
    if (!trip) {
      throw new StatementTripSnapshotError(`Trip ${snapshot.tripNumber} is unavailable`);
    }
    const childLoads = snapshot.loads.map(({ loadId }) => {
      const load = loadById.get(loadId);
      if (!load) {
        throw new StatementTripSnapshotError(
          `Trip ${snapshot.tripNumber} load ${loadId} is unavailable`
        );
      }
      return {
        loadId,
        loadNumber: load.loadNumber,
        customerName: load.customerName.trim() || "Unknown broker",
      };
    });
    const brokerKeys = new Set(
      childLoads.map(({ customerName }) => customerName.toLocaleLowerCase("en-US"))
    );
    return {
      tripId: line.tripId!,
      tripNumber: snapshot.tripNumber,
      completedAt: snapshot.completedAt,
      grossCents: snapshot.grossBasisCents,
      driverEarningCents: snapshot.driverPayCents,
      contributionCents: snapshot.contributionCents,
      payBasisLabel: display.payBasisLabel,
      vehicleCount: display.vehicleCount,
      pickupCount: trip.stops.filter(({ purpose }) => purpose === "Pickup").length,
      deliveryCount: trip.stops.filter(({ purpose }) => purpose === "Delivery").length,
      brokerCount: brokerKeys.size,
      loads: childLoads,
    };
  });
}
