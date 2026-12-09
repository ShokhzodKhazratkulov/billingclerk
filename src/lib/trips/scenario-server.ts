import "server-only";

import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import type { Cents } from "@/lib/money";
import {
  builderCandidateReason,
  driverDayBounds,
  readDriverDayBuilderRows,
} from "./builder-data";
import { analyzeTripCapacity } from "./capacity";
import { resolveTripCompensationPolicyTx } from "./compensation-policy-server";
import {
  MAPBOX_STYLE_URL,
  publicMapboxToken,
} from "./mapbox-navigation-server";
import { readTripResourceConflicts } from "./resource-availability";
import {
  buildTripScenarioPlan,
  type TripScenarioBookedPlanSource,
} from "./scenario-plan";
import type {
  TripScenarioBookedLoad,
  TripScenarioCandidateInput,
  TripScenarioPreview,
  TripScenarioPreviewInput,
  TripScenarioSourceRevision,
} from "./scenario-contract";
import { verifyTripLocationReceipt } from "./location-receipt";
import { readTripSettingsTx } from "./settings";

export type TripScenarioSourceErrorCode =
  | "driver_unavailable"
  | "candidate_location_invalid"
  | "selected_load_invalid"
  | "truck_unavailable"
  | "trailer_unavailable";

export class TripScenarioSourceError extends Error {
  constructor(
    readonly code: TripScenarioSourceErrorCode,
    message: string,
    readonly details?: unknown
  ) {
    super(message);
    this.name = "TripScenarioSourceError";
  }
}

const sourceRevisionSelect = {
  id: true,
  updatedAt: true,
  compensation: { select: { updatedAt: true } },
  driverWorkflow: { select: { updatedAt: true } },
  assignedVehicles: {
    where: { voidedAt: null },
    orderBy: [{ position: "asc" as const }, { id: "asc" as const }],
    select: { id: true, updatedAt: true },
  },
} satisfies Prisma.LoadSelect;

type SourceRevisionRow = Prisma.LoadGetPayload<{ select: typeof sourceRevisionSelect }>;

function iso(value: Date): string {
  return value.toISOString();
}

function grossCents(row: {
  compensation: { allocatedGrossCents: number; allocationStatus: string } | null;
}): Cents | null {
  return row.compensation?.allocationStatus === "Confirmed"
    ? row.compensation.allocatedGrossCents
    : null;
}

function sourceRevisions(input: {
  driver: { id: string; updatedAt: Date };
  truck: { id: string; updatedAt: Date } | null;
  trailer: { id: string; updatedAt: Date } | null;
  selectedLoadIds: readonly string[];
  revisionRows: readonly SourceRevisionRow[];
}): TripScenarioSourceRevision {
  const revisionsByLoad = new Map(input.revisionRows.map((row) => [row.id, row]));
  return {
    driver: { id: input.driver.id, updatedAt: iso(input.driver.updatedAt) },
    truck: input.truck
      ? { id: input.truck.id, updatedAt: iso(input.truck.updatedAt) }
      : null,
    trailer: input.trailer
      ? { id: input.trailer.id, updatedAt: iso(input.trailer.updatedAt) }
      : null,
    loads: input.selectedLoadIds.map((id) => {
      const row = revisionsByLoad.get(id);
      if (!row) {
        throw new TripScenarioSourceError(
          "selected_load_invalid",
          "A selected load is no longer available for this driver-day.",
          { loadIds: [id] }
        );
      }
      return {
        id: row.id,
        updatedAt: iso(row.updatedAt),
        compensationUpdatedAt: row.compensation ? iso(row.compensation.updatedAt) : null,
        workflowUpdatedAt: row.driverWorkflow ? iso(row.driverWorkflow.updatedAt) : null,
        vehicles: row.assignedVehicles.map((vehicle) => ({
          id: vehicle.id,
          updatedAt: iso(vehicle.updatedAt),
        })),
      };
    }),
  };
}

function scenarioFingerprint(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value), "utf8").digest("hex");
}

function sameNullableText(
  provided: string | null,
  canonical: string | null
): boolean {
  return provided === canonical;
}

/**
 * Candidate coordinates are never client authority. Each endpoint must carry
 * the short-lived receipt minted by the authenticated Mapbox retrieve route;
 * this service verifies it and rebuilds the planning facts from its signed
 * claims. Any edited display field is refused instead of silently attaching a
 * reviewed point to different text.
 */
function verifiedScenarioCandidates(
  candidates: readonly TripScenarioCandidateInput[],
  expected: { orgId: string; userId: string },
  now: Date
): TripScenarioCandidateInput[] {
  return candidates.map((candidate) => {
    const endpoint = (
      kind: "pickup" | "delivery",
      provided: TripScenarioCandidateInput[typeof kind]
    ): TripScenarioCandidateInput[typeof kind] => {
      const verified = verifyTripLocationReceipt(provided.receipt, expected, now);
      if (
        !verified.ok ||
        provided.storage !== verified.storage ||
        provided.name !== verified.location.name ||
        !sameNullableText(provided.address, verified.location.address) ||
        !sameNullableText(provided.locationType, verified.location.locationType) ||
        provided.latitude !== verified.location.latitude ||
        provided.longitude !== verified.location.longitude
      ) {
        throw new TripScenarioSourceError(
          "candidate_location_invalid",
          "A candidate map point changed or expired. Search and select it again.",
          { candidateId: candidate.candidateId, endpoint: kind }
        );
      }
      return {
        name: verified.location.name,
        address: verified.location.address,
        locationType: verified.location.locationType,
        latitude: verified.location.latitude,
        longitude: verified.location.longitude,
        storage: verified.storage,
        receipt: provided.receipt,
      };
    };
    return {
      ...candidate,
      pickup: endpoint("pickup", candidate.pickup),
      delivery: endpoint("delivery", candidate.delivery),
    };
  });
}

/**
 * Resolve one request-scoped scenario from tenant-owned facts. This is a
 * repeatable-read service, not a write proposal: the fingerprint identifies the
 * exact observed inputs but grants no later mutation authority.
 */
export async function previewTripScenario(
  tx: Prisma.TransactionClient,
  orgId: string,
  input: TripScenarioPreviewInput,
  context: { userId: string; now?: Date }
): Promise<TripScenarioPreview> {
  const now = context.now ?? new Date();
  const candidates = verifiedScenarioCandidates(
    input.candidates,
    { orgId, userId: context.userId },
    now
  );
  const bounds = driverDayBounds(input.pickupDate);
  const [driver, day, revisionRows, truck, trailer, settings] = await Promise.all([
    tx.driver.findFirst({
      where: { id: input.driverId, orgId, status: "Active" },
      select: {
        id: true,
        name: true,
        status: true,
        availabilityStatus: true,
        updatedAt: true,
      },
    }),
    readDriverDayBuilderRows(tx, orgId, input.driverId, input.pickupDate),
    input.loadIds.length === 0
      ? Promise.resolve([] as SourceRevisionRow[])
      : tx.load.findMany({
          where: { orgId, id: { in: input.loadIds } },
          select: sourceRevisionSelect,
        }),
    input.truckId
      ? tx.truck.findFirst({
          where: { id: input.truckId, orgId, archivedAt: null },
          select: { id: true, status: true, updatedAt: true },
        })
      : null,
    input.trailerId
      ? tx.trailer.findFirst({
          where: { id: input.trailerId, orgId, archivedAt: null },
          select: {
            id: true,
            status: true,
            nominalVehicleCapacity: true,
            updatedAt: true,
          },
        })
      : null,
    readTripSettingsTx(tx, orgId),
  ]);

  if (!driver) {
    throw new TripScenarioSourceError(
      "driver_unavailable",
      "That driver is not active or is outside this organization."
    );
  }
  if (input.truckId && (!truck || truck.status !== "Active")) {
    throw new TripScenarioSourceError(
      "truck_unavailable",
      "That truck is unavailable for this scenario."
    );
  }
  if (input.trailerId && (!trailer || trailer.status !== "Active")) {
    throw new TripScenarioSourceError(
      "trailer_unavailable",
      "That trailer is unavailable for this scenario."
    );
  }

  const selectedIds = new Set(input.loadIds);
  const rowById = new Map(day.rows.map((row) => [row.id, row]));
  const invalidLoads: Array<{ id: string; reason: string }> = [];
  for (const id of input.loadIds) {
    const row = rowById.get(id);
    if (!row) {
      invalidLoads.push({ id, reason: "not_found_or_out_of_scope" });
      continue;
    }
    const reason = builderCandidateReason(row, day.settledLoadIds);
    if (reason !== "eligible_move_to_trip") invalidLoads.push({ id, reason });
  }
  if (invalidLoads.length > 0) {
    throw new TripScenarioSourceError(
      "selected_load_invalid",
      "A selected load is no longer eligible for this driver-day.",
      { loads: invalidLoads }
    );
  }
  const selectedRows = day.rows.filter(({ id }) => selectedIds.has(id));
  if (selectedRows.length !== input.loadIds.length) {
    throw new TripScenarioSourceError(
      "selected_load_invalid",
      "A selected load is no longer available for this driver-day."
    );
  }

  const resources = {
    driverId: input.driverId,
    truckId: input.truckId,
    trailerId: input.trailerId,
  };
  const resourceConflicts = await readTripResourceConflicts(tx, orgId, resources, {
    plannedStartAt: bounds.start,
    plannedEndAt: bounds.endInclusive,
  });
  const policy = settings.driverPayEnabled
    ? await resolveTripCompensationPolicyTx(tx, orgId, input.driverId, bounds.start)
    : null;
  const bookedPlanSources: TripScenarioBookedPlanSource[] = selectedRows.map((row) => ({
    id: row.id,
    loadNumber: row.loadNumber,
    origin: row.origin,
    originAddress: row.originAddress,
    originType: row.originType,
    originLat: row.originLat,
    originLng: row.originLng,
    destination: row.destination,
    destinationAddress: row.destinationAddress,
    destinationType: row.destinationType,
    destLat: row.destLat,
    destLng: row.destLng,
    vehicleIds: row.assignedVehicles.map(({ id }) => id),
    grossCents: grossCents(row),
  }));
  const built = buildTripScenarioPlan({
    bookedLoads: bookedPlanSources,
    candidates,
    nominalVehicleCapacity: trailer?.nominalVehicleCapacity ?? null,
    driverPayEnabled: settings.driverPayEnabled,
    policy: policy?.input ?? null,
  });
  const nominalVehicleCapacity = trailer?.nominalVehicleCapacity ?? null;
  const bookedCommitCapacity = bookedPlanSources.length === 0
    ? analyzeTripCapacity([], [], nominalVehicleCapacity)
    : candidates.length === 0
      ? built.plan.capacity
      : buildTripScenarioPlan({
          bookedLoads: bookedPlanSources,
          candidates: [],
          nominalVehicleCapacity,
          driverPayEnabled: settings.driverPayEnabled,
          policy: policy?.input ?? null,
        }).plan.capacity;
  const revisions = sourceRevisions({
    driver,
    truck,
    trailer,
    selectedLoadIds: selectedRows.map(({ id }) => id),
    revisionRows,
  });
  const bookedLoads: TripScenarioBookedLoad[] = selectedRows.map((row) => ({
    id: row.id,
    loadNumber: row.loadNumber,
    customerName: row.customerName,
    origin: row.origin,
    destination: row.destination,
    activeVehicleCount: row.assignedVehicles.length,
    grossCents: grossCents(row),
    billingHref: `/billing?load=${encodeURIComponent(row.id)}`,
  }));
  const bookedSourceFacts = selectedRows.map((row) => ({
    id: row.id,
    loadNumber: row.loadNumber,
    status: row.status,
    route: [
      row.origin,
      row.originAddress,
      row.originType,
      row.originLat,
      row.originLng,
      row.destination,
      row.destinationAddress,
      row.destinationType,
      row.destLat,
      row.destLng,
    ],
    compensation: row.compensation,
    workflow: row.driverWorkflow,
    activeTripIds: row.tripLoads.map(({ tripId }) => tripId).sort(),
    vehicles: row.assignedVehicles.map((vehicle) => ({
      id: vehicle.id,
      activeMovementTripIds: vehicle.movements.map(({ tripId }) => tripId).sort(),
    })),
    settledByLine: day.settledLoadIds.has(row.id),
  }));
  const bookedCommitFingerprint = scenarioFingerprint({
    orgId,
    pickupDate: input.pickupDate,
    resources,
    revisions,
    sourceFacts: bookedSourceFacts,
    nominalVehicleCapacity: trailer?.nominalVehicleCapacity ?? null,
    resourceConflicts,
  });
  const fingerprint = scenarioFingerprint({
    bookedCommitFingerprint,
    candidates,
    driverPayEnabled: settings.driverPayEnabled,
    policy: policy?.input ?? null,
  });

  return {
    scenarioFingerprint: fingerprint,
    bookedCommitFingerprint,
    bookedCommit: {
      capacity: bookedCommitCapacity,
      resourceConflicts,
    },
    generatedAt: now.toISOString(),
    map: {
      publicToken: publicMapboxToken(),
      styleUrl: MAPBOX_STYLE_URL,
    },
    driver: {
      id: driver.id,
      name: driver.name,
      status: driver.status,
      availabilityStatus: driver.availabilityStatus,
    },
    pickupDate: input.pickupDate,
    resources: {
      truckId: input.truckId,
      trailerId: input.trailerId,
      nominalVehicleCapacity: trailer?.nominalVehicleCapacity ?? null,
    },
    bookedLoads,
    candidates,
    sourceRevisions: revisions,
    plan: built.plan,
    economics: built.economics,
    resourceConflicts,
    persistence: {
      bookedLoadIds: selectedRows.map(({ id }) => id),
      candidatesAreEphemeral: true,
    },
  };
}
