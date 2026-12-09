import "server-only";

import { Prisma } from "@prisma/client";
import { refuse, type AccidentRefusal } from "./refusal";

type Tx = Prisma.TransactionClient;

export interface LockedAccident {
  id: string;
  orgId: string;
  accidentNumber: string;
  occurredOn: Date;
  occurredTime: string | null;
  state: string | null;
  city: string | null;
  locationNote: string | null;
  driverId: string | null;
  driverNameSnapshot: string | null;
  truckId: string | null;
  trailerId: string | null;
  tripId: string | null;
  loadId: string | null;
  fatalities: number;
  injuries: number;
  towAway: boolean;
  hazmatRelease: boolean;
  driverCondition: string;
  policeAgency: string | null;
  policeReportNumber: string | null;
  driverReceivedMovingTrafficCitationWithin32Hours: boolean;
  operatedOnPublicRoadInCommerce: boolean | null;
  part382CoveredAndSafetySensitive: boolean | null;
  excludedActivityOnly: boolean | null;
  drugTestRequired: boolean;
  drugTestCompletedOn: Date | null;
  preventability: string | null;
  cargoVinSnapshot: Prisma.JsonValue | null;
  narrative: string | null;
  policeReportVersionId: string | null;
  archivedAt: Date | null;
  version: number;
}

export interface SubjectIds {
  driverId: string | null;
  truckId: string | null;
  trailerId: string | null;
  tripId: string | null;
  loadId: string | null;
}

export interface SubjectRequest {
  driverId: string | null | undefined;
  truckId: string | null | undefined;
  trailerId: string | null | undefined;
  tripId: string | null | undefined;
  loadId: string | null | undefined;
}

type SubjectResolution =
  | { ok: true; ids: SubjectIds; driverName: string | null }
  | { ok: false; refusal: AccidentRefusal };

export async function lockAccident(
  tx: Tx,
  orgId: string,
  id: string
): Promise<LockedAccident | null> {
  const rows = await tx.$queryRaw<LockedAccident[]>`
    SELECT * FROM "Accident"
    WHERE "id" = ${id} AND "orgId" = ${orgId}
    FOR UPDATE`;
  return rows[0] ?? null;
}

export async function resolveSubjects(
  tx: Tx,
  orgId: string,
  requested: SubjectRequest,
  deriveFromLoad: boolean
): Promise<SubjectResolution> {
  let { driverId, truckId, trailerId } = requested;
  const tripId = requested.tripId ?? null;
  const loadId = requested.loadId ?? null;
  if (loadId) {
    const load = await tx.load.findFirst({
      where: { id: loadId, orgId },
      select: {
        id: true,
        driverId: true,
        truckId: true,
        trailerId: true,
      },
    });
    if (!load) return { ok: false, refusal: refuse("load-not-found").refusal };
    if (deriveFromLoad) {
      if (driverId === undefined) driverId = load.driverId;
      if (truckId === undefined) truckId = load.truckId;
      if (trailerId === undefined) trailerId = load.trailerId;
    }
  }
  let driverName: string | null = null;
  if (driverId) {
    const driver = await tx.driver.findFirst({
      where: { id: driverId, orgId },
      select: { id: true, name: true },
    });
    if (!driver) {
      return { ok: false, refusal: refuse("driver-not-found").refusal };
    }
    driverName = driver.name.trim() || null;
  }
  if (
    truckId &&
    !(await tx.truck.findFirst({
      where: { id: truckId, orgId },
      select: { id: true },
    }))
  ) {
    return { ok: false, refusal: refuse("truck-not-found").refusal };
  }
  if (
    trailerId &&
    !(await tx.trailer.findFirst({
      where: { id: trailerId, orgId },
      select: { id: true },
    }))
  ) {
    return { ok: false, refusal: refuse("trailer-not-found").refusal };
  }
  if (
    tripId &&
    !(await tx.trip.findFirst({
      where: { id: tripId, orgId },
      select: { id: true },
    }))
  ) {
    return { ok: false, refusal: refuse("trip-not-found").refusal };
  }
  return {
    ok: true,
    ids: {
      driverId: driverId ?? null,
      truckId: truckId ?? null,
      trailerId: trailerId ?? null,
      tripId,
      loadId,
    },
    driverName,
  };
}

export async function snapshotCargo(
  tx: Tx,
  orgId: string,
  loadId: string | null
): Promise<Prisma.InputJsonObject[] | null> {
  if (!loadId) return null;
  const vehicles = await tx.vehicle.findMany({
    where: { orgId, assignedLoadId: loadId, voidedAt: null },
    orderBy: { position: "asc" },
    select: {
      id: true,
      normalizedVin: true,
      rawVin: true,
      vehicleInfo: true,
      position: true,
    },
  });
  return vehicles.map(
    (vehicle): Prisma.InputJsonObject => ({
      vehicleId: vehicle.id,
      vin: vehicle.normalizedVin ?? vehicle.rawVin,
      label: vehicle.vehicleInfo,
      position: vehicle.position,
    })
  );
}
