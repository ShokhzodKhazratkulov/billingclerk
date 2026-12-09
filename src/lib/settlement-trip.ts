import "server-only";

import type { Prisma } from "@prisma/client";
import { readTripSettingsTx } from "./trips/settings";
export {
  directLoadTripExclusion,
  SETTLEMENT_TRIP_OWNERSHIP_STATUSES,
} from "./settlement-trip-query";

export class SettlementTripSourceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SettlementTripSourceError";
  }
}

export class SettlementClaimRaceError extends Error {
  constructor(
    public readonly grain: "trip" | "trip-load" | "load",
    public readonly lostCount: number
  ) {
    super(`settlement finalize lost ${lostCount} ${grain} source(s) to a concurrent claim`);
    this.name = "SettlementClaimRaceError";
  }
}

/** The rollout setting is read inside settlement assembly (C-2), never only in UI. */
export async function isTripPayEnabledForSettlementTx(
  tx: Prisma.TransactionClient,
  orgId: string
): Promise<boolean> {
  const settings = await readTripSettingsTx(tx, orgId);
  return settings.tripsEnabled && settings.driverPayEnabled;
}

export interface TripSettlementSnapshot {
  version: 1;
  tripCompensationId: string;
  tripNumber: string;
  completedAt: string;
  grossBasisCents: number;
  driverPayCents: number;
  contributionCents: number;
  calculationSnapshot: Prisma.JsonValue;
  loads: Array<{ loadId: string; allocatedGrossCentsAtConfirm: number }>;
}

export interface TripSettlementLine {
  kind: "trip";
  loadId: null;
  tripId: string;
  label: string;
  amountCents: number;
  planId: null;
  recurringDeductionId: null;
  sourceType: "trip-pay";
  proposedAmountCents: number;
  codPolicy: null;
  policySource: null;
  overrideReason: null;
  sourceSnapshot: Prisma.InputJsonValue;
  childLoadIds: string[];
}

export interface TripAwaitingCompensation {
  tripId: string;
  tripNumber: string;
  completedAt: string;
  loadCount: number;
}

export interface TripSettlementCollection {
  lines: TripSettlementLine[];
  awaitingCompensation: TripAwaitingCompensation[];
}

const tripSettlementSelect = {
  id: true,
  tripNumber: true,
  status: true,
  driverId: true,
  completedAt: true,
  settledOnSettlementId: true,
  tripLoads: {
    where: { removedAt: null },
    orderBy: { loadId: "asc" as const },
    select: { loadId: true },
  },
  compensations: {
    where: { status: "Confirmed" },
    orderBy: { confirmedAt: "desc" as const },
    take: 1,
    select: {
      id: true,
      status: true,
      grossBasisCents: true,
      driverPayCents: true,
      contributionCents: true,
      calculationSnapshot: true,
      loads: {
        where: { voidedAt: null },
        orderBy: { loadId: "asc" as const },
        select: { loadId: true, allocatedGrossCentsAtConfirm: true },
      },
    },
  },
} satisfies Prisma.TripSelect;

type TripSettlementRow = Prisma.TripGetPayload<{ select: typeof tripSettlementSelect }>;

function sameIds(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function sameFrozenLoads(
  left: readonly { loadId: string; allocatedGrossCentsAtConfirm: number }[],
  right: readonly { loadId: string; allocatedGrossCentsAtConfirm: number }[]
): boolean {
  return left.length === right.length && left.every((value, index) =>
    value.loadId === right[index]?.loadId &&
    value.allocatedGrossCentsAtConfirm === right[index]?.allocatedGrossCentsAtConfirm
  );
}

function normalizeJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(normalizeJson);
  if (!value || typeof value !== "object") return value;
  const source = value as Record<string, unknown>;
  return Object.fromEntries(
    Object.keys(source).sort().map((key) => [key, normalizeJson(source[key])])
  );
}

function sameJson(left: unknown, right: unknown): boolean {
  return JSON.stringify(normalizeJson(left)) === JSON.stringify(normalizeJson(right));
}

function lineFromTrip(row: TripSettlementRow): TripSettlementLine | null {
  const compensation = row.compensations[0];
  if (!compensation) return null;
  if (!row.completedAt) {
    throw new SettlementTripSourceError(`Completed Trip ${row.tripNumber} has no completion time.`);
  }
  const activeLoadIds = row.tripLoads.map(({ loadId }) => loadId);
  const frozenLoadIds = compensation.loads.map(({ loadId }) => loadId);
  if (activeLoadIds.length === 0 || !sameIds(activeLoadIds, frozenLoadIds)) {
    throw new SettlementTripSourceError(
      `Trip ${row.tripNumber} no longer matches its confirmed compensation. Void and re-confirm Trip pay before drafting payroll.`
    );
  }
  const snapshot: TripSettlementSnapshot = {
    version: 1,
    tripCompensationId: compensation.id,
    tripNumber: row.tripNumber,
    completedAt: row.completedAt.toISOString(),
    grossBasisCents: compensation.grossBasisCents,
    driverPayCents: compensation.driverPayCents,
    contributionCents: compensation.contributionCents,
    calculationSnapshot: compensation.calculationSnapshot,
    loads: compensation.loads.map((load) => ({
      loadId: load.loadId,
      allocatedGrossCentsAtConfirm: load.allocatedGrossCentsAtConfirm,
    })),
  };
  return {
    kind: "trip",
    loadId: null,
    tripId: row.id,
    label: `Trip ${row.tripNumber}`,
    amountCents: compensation.driverPayCents,
    planId: null,
    recurringDeductionId: null,
    sourceType: "trip-pay",
    proposedAmountCents: compensation.driverPayCents,
    codPolicy: null,
    policySource: null,
    overrideReason: null,
    sourceSnapshot: snapshot as unknown as Prisma.InputJsonValue,
    childLoadIds: activeLoadIds,
  };
}

/** Completed Trips are earned on completedAt, never on allDeliveredAt. */
export async function collectTripSettlementPayTx(input: {
  tx: Prisma.TransactionClient;
  orgId: string;
  driverId: string;
  periodStart: Date;
  periodEnd: Date;
  enabled: boolean;
}): Promise<TripSettlementCollection> {
  if (!input.enabled) return { lines: [], awaitingCompensation: [] };
  const rows = await input.tx.trip.findMany({
    where: {
      orgId: input.orgId,
      driverId: input.driverId,
      status: "Completed",
      completedAt: { gte: input.periodStart, lte: input.periodEnd },
      settledOnSettlementId: null,
    },
    orderBy: [{ completedAt: "asc" }, { tripNumber: "asc" }],
    select: tripSettlementSelect,
  });
  const lines: TripSettlementLine[] = [];
  const awaitingCompensation: TripAwaitingCompensation[] = [];
  for (const row of rows) {
    const line = lineFromTrip(row);
    if (line) {
      lines.push(line);
    } else {
      if (!row.completedAt) {
        throw new SettlementTripSourceError(`Completed Trip ${row.tripNumber} has no completion time.`);
      }
      awaitingCompensation.push({
        tripId: row.id,
        tripNumber: row.tripNumber,
        completedAt: row.completedAt.toISOString(),
        loadCount: row.tripLoads.length,
      });
    }
  }
  return { lines, awaitingCompensation };
}

export function settlementCoverageLoadIds(
  directLoadIds: readonly string[],
  tripLines: readonly Pick<TripSettlementLine, "childLoadIds">[]
): string[] {
  return [...new Set([
    ...directLoadIds,
    ...tripLines.flatMap((line) => line.childLoadIds),
  ])].sort();
}

type PersistedSettlementLine = {
  kind: string;
  loadId: string | null;
  tripId: string | null;
  amountCents: number;
  sourceType: string | null;
  sourceSnapshot: unknown;
};

export interface SettlementSourceResolution {
  directLoadIds: string[];
  tripIds: string[];
  tripChildLoadIds: string[];
  coverageLoadIds: string[];
}

export function parseTripSettlementSnapshot(value: unknown): TripSettlementSnapshot | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (
    row.version !== 1 ||
    typeof row.tripCompensationId !== "string" ||
    typeof row.tripNumber !== "string" ||
    typeof row.completedAt !== "string" ||
    !Number.isInteger(row.grossBasisCents) || (row.grossBasisCents as number) < 0 ||
    !Number.isInteger(row.driverPayCents) || (row.driverPayCents as number) < 0 ||
    !Number.isInteger(row.contributionCents) ||
    !row.calculationSnapshot ||
    typeof row.calculationSnapshot !== "object" ||
    Array.isArray(row.calculationSnapshot) ||
    !Array.isArray(row.loads)
  ) return null;
  const loads = row.loads as unknown[];
  if (loads.some((value) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return true;
    const load = value as Record<string, unknown>;
    return typeof load.loadId !== "string" ||
      !Number.isInteger(load.allocatedGrossCentsAtConfirm) ||
      (load.allocatedGrossCentsAtConfirm as number) < 0;
  })) return null;
  return row as unknown as TripSettlementSnapshot;
}

/** Revalidates every Trip earning against its frozen compensation before claim. */
export async function resolveSettlementSourcesTx(input: {
  tx: Prisma.TransactionClient;
  orgId: string;
  driverId: string;
  periodStart: Date;
  periodEnd: Date;
  lines: readonly PersistedSettlementLine[];
}): Promise<SettlementSourceResolution> {
  const directLoadIds = input.lines
    .filter((line) => line.kind === "load" && line.loadId)
    .map((line) => line.loadId!);
  const tripLines = input.lines.filter((line) => line.kind === "trip");
  const tripIds = tripLines.map((line) => line.tripId).filter((id): id is string => !!id);
  if (new Set(directLoadIds).size !== directLoadIds.length ||
      tripIds.length !== tripLines.length || new Set(tripIds).size !== tripIds.length) {
    throw new SettlementTripSourceError("This Draft contains duplicate or malformed earning sources. Rebuild it.");
  }
  if (tripIds.length === 0) {
    return {
      directLoadIds,
      tripIds: [],
      tripChildLoadIds: [],
      coverageLoadIds: [...directLoadIds].sort(),
    };
  }
  const trips = await input.tx.trip.findMany({
    where: { id: { in: tripIds }, orgId: input.orgId },
    select: tripSettlementSelect,
  });
  if (trips.length !== tripIds.length) {
    throw new SettlementTripSourceError("A Trip on this Draft changed or disappeared. Rebuild it.");
  }
  const byId = new Map(trips.map((trip) => [trip.id, trip]));
  const tripChildLoadIds: string[] = [];
  for (const line of tripLines) {
    const trip = byId.get(line.tripId!);
    const snapshot = parseTripSettlementSnapshot(line.sourceSnapshot);
    const compensation = trip?.compensations[0];
    const frozenLoadIds = compensation?.loads.map(({ loadId }) => loadId) ?? [];
    const activeLoadIds = trip?.tripLoads.map(({ loadId }) => loadId) ?? [];
    const snapshotLoads = snapshot?.loads
      .map((load) => ({ ...load }))
      .sort((left, right) => left.loadId.localeCompare(right.loadId)) ?? [];
    const snapshotLoadIds = snapshotLoads.map(({ loadId }) => loadId);
    if (!trip || trip.status !== "Completed" || trip.driverId !== input.driverId ||
        trip.settledOnSettlementId !== null ||
        !trip.completedAt || trip.completedAt < input.periodStart || trip.completedAt > input.periodEnd ||
        !compensation || line.sourceType !== "trip-pay" || !snapshot ||
        snapshot.tripCompensationId !== compensation.id ||
        snapshot.tripNumber !== trip.tripNumber ||
        snapshot.completedAt !== trip.completedAt.toISOString() ||
        snapshot.grossBasisCents !== compensation.grossBasisCents ||
        snapshot.driverPayCents !== compensation.driverPayCents ||
        snapshot.contributionCents !== compensation.contributionCents ||
        !sameJson(snapshot.calculationSnapshot, compensation.calculationSnapshot) ||
        line.amountCents !== compensation.driverPayCents ||
        !sameIds(activeLoadIds, frozenLoadIds) ||
        !sameIds(activeLoadIds, snapshotLoadIds) ||
        !sameFrozenLoads(compensation.loads, snapshotLoads)) {
      throw new SettlementTripSourceError(
        `Trip ${trip?.tripNumber ?? line.tripId} changed after Draft assembly. Rebuild the statement.`
      );
    }
    tripChildLoadIds.push(...activeLoadIds);
  }
  if (new Set(tripChildLoadIds).size !== tripChildLoadIds.length ||
      directLoadIds.some((id) => tripChildLoadIds.includes(id))) {
    throw new SettlementTripSourceError("A load appears in more than one earning source. Rebuild the Draft.");
  }
  return {
    directLoadIds,
    tripIds,
    tripChildLoadIds,
    coverageLoadIds: [...directLoadIds, ...tripChildLoadIds].sort(),
  };
}

/** Conditional claims are the atomic double-pay guard; count shortfall throws. */
export async function claimSettlementSourcesTx(
  tx: Prisma.TransactionClient,
  orgId: string,
  settlementId: string,
  sources: SettlementSourceResolution
): Promise<void> {
  if (sources.tripIds.length > 0) {
    const trips = await tx.trip.updateMany({
      where: { id: { in: sources.tripIds }, orgId, settledOnSettlementId: null },
      data: { settledOnSettlementId: settlementId },
    });
    if (trips.count !== sources.tripIds.length) {
      throw new SettlementClaimRaceError("trip", sources.tripIds.length - trips.count);
    }
  }
  if (sources.tripChildLoadIds.length > 0) {
    const children = await tx.load.updateMany({
      where: { id: { in: sources.tripChildLoadIds }, orgId, settledOnSettlementId: null },
      data: { settledOnSettlementId: settlementId },
    });
    if (children.count !== sources.tripChildLoadIds.length) {
      throw new SettlementClaimRaceError("trip-load", sources.tripChildLoadIds.length - children.count);
    }
  }
  if (sources.directLoadIds.length > 0) {
    const direct = await tx.load.updateMany({
      where: { id: { in: sources.directLoadIds }, orgId, settledOnSettlementId: null },
      data: { settledOnSettlementId: settlementId },
    });
    if (direct.count !== sources.directLoadIds.length) {
      throw new SettlementClaimRaceError("load", sources.directLoadIds.length - direct.count);
    }
  }
}

/** Void releases both grains but never mutates confirmed Trip compensation. */
export async function releaseSettlementSourcesTx(
  tx: Prisma.TransactionClient,
  orgId: string,
  settlementId: string
): Promise<{ releasedTripCount: number; releasedLoadCount: number }> {
  const releasedTrips = await tx.trip.updateMany({
    where: { orgId, settledOnSettlementId: settlementId },
    data: { settledOnSettlementId: null },
  });
  const releasedLoads = await tx.load.updateMany({
    where: { orgId, settledOnSettlementId: settlementId },
    data: { settledOnSettlementId: null },
  });
  return { releasedTripCount: releasedTrips.count, releasedLoadCount: releasedLoads.count };
}
