import "server-only";

import type { Prisma } from "@prisma/client";
import type { OrgSession } from "@/lib/require-auth";
import { mintTripLocationReceipt } from "./location-receipt";
import type {
  TripPlanningCandidateListInput,
  TripPlanningCandidateListResponse,
  TripPlanningCandidateLocation,
  TripPlanningCandidateView,
} from "./planning-candidate-contract";

export const planningCandidateSelect = {
  id: true,
  orgId: true,
  tripId: true,
  status: true,
  version: true,
  label: true,
  reference: true,
  notes: true,
  pickupProvider: true,
  pickupMapboxId: true,
  pickupName: true,
  pickupAddress: true,
  pickupCity: true,
  pickupState: true,
  pickupPostalCode: true,
  pickupLocationType: true,
  pickupLatitude: true,
  pickupLongitude: true,
  deliveryProvider: true,
  deliveryMapboxId: true,
  deliveryName: true,
  deliveryAddress: true,
  deliveryCity: true,
  deliveryState: true,
  deliveryPostalCode: true,
  deliveryLocationType: true,
  deliveryLatitude: true,
  deliveryLongitude: true,
  provisionalGrossCents: true,
  capacityUnits: true,
  dismissedAt: true,
  createdAt: true,
  updatedAt: true,
  trip: { select: { status: true } },
} satisfies Prisma.TripPlanningCandidateSelect;

export type PlanningCandidateRow = Prisma.TripPlanningCandidateGetPayload<{
  select: typeof planningCandidateSelect;
}>;

function location(row: PlanningCandidateRow, endpoint: "pickup" | "delivery"):
TripPlanningCandidateLocation {
  return endpoint === "pickup"
    ? {
        provider: "mapbox",
        mapboxId: row.pickupMapboxId,
        name: row.pickupName,
        address: row.pickupAddress,
        city: row.pickupCity,
        state: row.pickupState,
        postalCode: row.pickupPostalCode,
        locationType: row.pickupLocationType,
        latitude: row.pickupLatitude,
        longitude: row.pickupLongitude,
      }
    : {
        provider: "mapbox",
        mapboxId: row.deliveryMapboxId,
        name: row.deliveryName,
        address: row.deliveryAddress,
        city: row.deliveryCity,
        state: row.deliveryState,
        postalCode: row.deliveryPostalCode,
        locationType: row.deliveryLocationType,
        latitude: row.deliveryLatitude,
        longitude: row.deliveryLongitude,
      };
}

export function projectTripPlanningCandidate(
  row: PlanningCandidateRow,
  actor: Pick<OrgSession, "orgId" | "userId">,
  now = new Date()
): TripPlanningCandidateView {
  const pickup = location(row, "pickup");
  const delivery = location(row, "delivery");
  const planningState = row.status === "Dismissed"
    ? "dismissed" as const
    : row.tripId !== null && row.trip?.status !== "Planning"
      ? "trip_not_planning" as const
      : "available" as const;
  // Receipts remain short-lived and actor-bound, while `storage: permanent`
  // truthfully preserves the provenance of the canonical Mapbox facts copied
  // into this row. The browser still cannot author or persist raw coordinates.
  const scenarioCandidate = planningState === "available" ? {
    candidateId: row.id,
    label: row.label,
    pickup: {
      name: pickup.name,
      address: pickup.address,
      locationType: pickup.locationType,
      latitude: pickup.latitude,
      longitude: pickup.longitude,
      storage: "permanent" as const,
      receipt: mintTripLocationReceipt({
        ...actor,
        mapboxId: pickup.mapboxId,
        storage: "permanent",
        location: {
          name: pickup.name,
          address: pickup.address,
          city: pickup.city,
          state: pickup.state,
          postalCode: pickup.postalCode,
          locationType: pickup.locationType,
          latitude: pickup.latitude,
          longitude: pickup.longitude,
        },
        now,
      }),
    },
    delivery: {
      name: delivery.name,
      address: delivery.address,
      locationType: delivery.locationType,
      latitude: delivery.latitude,
      longitude: delivery.longitude,
      storage: "permanent" as const,
      receipt: mintTripLocationReceipt({
        ...actor,
        mapboxId: delivery.mapboxId,
        storage: "permanent",
        location: {
          name: delivery.name,
          address: delivery.address,
          city: delivery.city,
          state: delivery.state,
          postalCode: delivery.postalCode,
          locationType: delivery.locationType,
          latitude: delivery.latitude,
          longitude: delivery.longitude,
        },
        now,
      }),
    },
    vehicleCount: row.capacityUnits,
    provisionalGrossCents: row.provisionalGrossCents,
  } : null;
  return {
    id: row.id,
    tripId: row.tripId,
    status: row.status as TripPlanningCandidateView["status"],
    version: row.version,
    label: row.label,
    reference: row.reference,
    notes: row.notes,
    pickup,
    delivery,
    provisionalGrossCents: row.provisionalGrossCents,
    capacityUnits: row.capacityUnits,
    dismissedAt: row.dismissedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    planningState,
    scenarioCandidate,
  };
}

function scopeWhere(
  orgId: string,
  input: TripPlanningCandidateListInput
): Prisma.TripPlanningCandidateWhereInput {
  return {
    orgId,
    status: input.status,
    ...(input.scope === "unassigned" ? { tripId: null } : {}),
    ...(input.scope === "trip" ? { tripId: input.tripId } : {}),
  };
}

export async function readTripPlanningCandidate(
  tx: Prisma.TransactionClient,
  actor: Pick<OrgSession, "orgId" | "userId">,
  candidateId: string,
  now = new Date()
): Promise<TripPlanningCandidateView | null> {
  const row = await tx.tripPlanningCandidate.findFirst({
    where: { orgId: actor.orgId, id: candidateId },
    select: planningCandidateSelect,
  });
  return row ? projectTripPlanningCandidate(row, actor, now) : null;
}

export async function listTripPlanningCandidates(
  tx: Prisma.TransactionClient,
  actor: Pick<OrgSession, "orgId" | "userId">,
  input: TripPlanningCandidateListInput,
  now = new Date()
): Promise<TripPlanningCandidateListResponse | { ok: false; code: "candidate_cursor_invalid"; message: string }> {
  const base = scopeWhere(actor.orgId, input);
  const cursor = input.cursor
    ? await tx.tripPlanningCandidate.findFirst({
        where: { ...base, id: input.cursor },
        select: { id: true, createdAt: true },
      })
    : null;
  if (input.cursor && !cursor) {
    return {
      ok: false,
      code: "candidate_cursor_invalid",
      message: "That candidate page cursor is no longer valid.",
    };
  }
  const rows = await tx.tripPlanningCandidate.findMany({
    where: {
      ...base,
      ...(cursor ? {
        OR: [
          { createdAt: { lt: cursor.createdAt } },
          { createdAt: cursor.createdAt, id: { lt: cursor.id } },
        ],
      } : {}),
    },
    select: planningCandidateSelect,
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: input.limit + 1,
  });
  const hasMore = rows.length > input.limit;
  const page = hasMore ? rows.slice(0, input.limit) : rows;
  return {
    items: page.map((row) => projectTripPlanningCandidate(row, actor, now)),
    nextCursor: hasMore ? page.at(-1)?.id ?? null : null,
    cache: "private_no_store",
  };
}
