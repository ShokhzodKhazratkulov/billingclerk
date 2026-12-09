import "server-only";

import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { takeAdvisoryXactLock } from "@/lib/advisory-lock";

export const TRIP_COMMANDS = [
  "create",
  "add_load",
  "remove_load",
  "assign_resources",
  "update_plan",
  "reorder_stops",
  "ready",
  "release",
  "amend",
  "acknowledge",
  "start",
  "arrive_stop",
  "depart_stop",
  "pickup_movement",
  "deliver_movement",
  "complete",
  "cancel",
  "confirm_compensation",
  "void_compensation",
] as const;

export type TripCommandName = (typeof TRIP_COMMANDS)[number];
export type TripCommandEffect =
  | "created"
  | "load_added"
  | "load_removed"
  | "resources_assigned"
  | "plan_updated"
  | "stops_reordered"
  | "marked_ready"
  | "released"
  | "amended"
  | "acknowledged"
  | "started"
  | "stop_arrived"
  | "stop_departed"
  | "movement_picked_up"
  | "movement_delivered"
  | "all_delivered"
  | "completed"
  | "cancelled"
  | "compensation_confirmed"
  | "compensation_voided";

export interface TripMutationReceipt {
  tripId: string;
  tripNumber: string;
  status: string;
  version: number;
  effect: TripCommandEffect;
  subjectId?: string;
}

export type TripWriteFailureCode =
  | "idempotency_collision"
  | "trip_not_found"
  | "trip_anchor_receipt_invalid"
  | "trip_anchor_not_permanent"
  | "planning_candidate_not_found"
  | "planning_candidate_not_active"
  | "planning_candidate_stale"
  | "planning_candidate_already_attached"
  | "stale_version"
  | "trip_not_planning"
  | "trip_not_ready_status"
  | "trip_not_released"
  | "trip_not_in_progress"
  | "trip_not_all_delivered"
  | "trip_not_amendable"
  | "trip_not_ready"
  | "trip_capacity_override_stale"
  | "trip_capacity_override_unauthorized"
  | "trip_already_acknowledged"
  | "trip_closeout_blocked"
  | "trip_closeout_warning"
  | "trip_driver_mismatch"
  | "trip_custody_blocked"
  | "trip_projection_blocked"
  | "load_not_found"
  | "load_directly_dispatched"
  | "load_in_another_trip"
  | "load_already_in_trip"
  | "load_not_in_trip"
  | "opportunity_stale"
  | "opportunity_not_eligible"
  | "direct_workflow_started"
  | "load_settled"
  | "driver_not_found"
  | "driver_unavailable"
  | "truck_not_found"
  | "truck_out_of_service"
  | "truck_unavailable"
  | "trailer_not_found"
  | "trailer_out_of_service"
  | "trailer_unavailable"
  | "driver_day_changed"
  | "no_eligible_loads"
  | "vehicle_identity_missing"
  | "invalid_stop_order"
  | "invalid_movement_order"
  | "stop_not_found"
  | "stop_state_conflict"
  | "stop_in_use"
  | "movement_not_found"
  | "movement_state_conflict"
  | "trip_driver_missing"
  | "trip_driver_changed"
  | "trip_not_completed"
  | "trip_compensation_exists"
  | "trip_compensation_not_found"
  | "trip_compensation_settled"
  | "trip_compensation_source_invalid"
  | "trip_compensation_load_in_use"
  | "trip_compensation_policy_not_found"
  | "trip_compensation_mileage_missing"
  | "trip_compensation_manual_pay_missing"
  | "trip_compensation_invalid"
  | "load_compensation_frozen";

export interface TripWriteFailure {
  ok: false;
  code: TripWriteFailureCode;
  message: string;
  currentVersion?: number;
  details?: Record<string, unknown>;
}

export type TripWriteResult =
  | { ok: true; receipt: TripMutationReceipt }
  | TripWriteFailure;

interface BeginCommandInput {
  orgId: string;
  tripId: string;
  requestId: string;
  command: Exclude<TripCommandName, "create">;
  payload: unknown;
}

interface BeginCreateInput {
  orgId: string;
  requestId: string;
  payload: unknown;
}

type BeginResult =
  | { kind: "fresh"; payloadHash: string }
  | { kind: "replay"; receipt: TripMutationReceipt }
  | { kind: "collision" };

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, entry]) => entry !== undefined)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, entry]) => [key, canonicalize(entry)])
    );
  }
  return value;
}

export function hashTripCommandIntent(
  command: string,
  tripId: string | null,
  payload: unknown
): string {
  const canonical = JSON.stringify(canonicalize({ command, tripId, payload }));
  return createHash("sha256").update(canonical, "utf8").digest("hex");
}

function parseReceipt(value: Prisma.JsonValue | null): TripMutationReceipt | null {
  if (!value || Array.isArray(value) || typeof value !== "object") return null;
  const row = value as Record<string, Prisma.JsonValue>;
  const effect = row.effect;
  if (
    typeof row.tripId !== "string" ||
    typeof row.tripNumber !== "string" ||
    typeof row.status !== "string" ||
    typeof row.version !== "number" ||
    !Number.isSafeInteger(row.version) ||
    typeof effect !== "string" ||
    !([
      "created",
      "load_added",
      "load_removed",
      "resources_assigned",
      "plan_updated",
      "stops_reordered",
      "marked_ready",
      "released",
      "amended",
      "acknowledged",
      "started",
      "stop_arrived",
      "stop_departed",
      "movement_picked_up",
      "movement_delivered",
      "all_delivered",
      "completed",
      "cancelled",
      "compensation_confirmed",
      "compensation_voided",
    ] as const)
      .includes(effect as TripCommandEffect)
  ) return null;
  return {
    tripId: row.tripId,
    tripNumber: row.tripNumber,
    status: row.status,
    version: row.version,
    effect: effect as TripCommandEffect,
    ...(typeof row.subjectId === "string" ? { subjectId: row.subjectId } : {}),
  };
}

async function readReplay(
  tx: Prisma.TransactionClient,
  input: {
    orgId: string;
    requestId: string;
    command: TripCommandName;
    tripId: string | null;
    payloadHash: string;
  }
): Promise<BeginResult | null> {
  const existing = await tx.tripCommand.findFirst({
    where: { orgId: input.orgId, requestId: input.requestId },
    select: { tripId: true, command: true, payloadHash: true, result: true },
  });
  if (!existing) return null;
  if (
    existing.command !== input.command ||
    existing.payloadHash !== input.payloadHash ||
    (input.tripId !== null && existing.tripId !== input.tripId)
  ) return { kind: "collision" };
  const receipt = parseReceipt(existing.result);
  return receipt ? { kind: "replay", receipt } : { kind: "collision" };
}

/** Normal Trip commands lock trip first, then the org-scoped request key. */
export async function beginTripCommand(
  tx: Prisma.TransactionClient,
  input: BeginCommandInput
): Promise<BeginResult> {
  const payloadHash = hashTripCommandIntent(input.command, input.tripId, input.payload);
  await takeAdvisoryXactLock(tx, `${input.orgId}:trip:${input.tripId}`);
  await takeAdvisoryXactLock(tx, `${input.orgId}:${input.requestId}`);
  return (
    await readReplay(tx, { ...input, payloadHash }) ??
    { kind: "fresh", payloadHash }
  );
}

/**
 * Creation has no durable trip id yet, so request-id serialization comes first.
 * The stored command supplies the generated trip id on every retry.
 */
export async function beginCreateTripCommand(
  tx: Prisma.TransactionClient,
  input: BeginCreateInput
): Promise<BeginResult> {
  const payloadHash = hashTripCommandIntent("create", null, input.payload);
  await takeAdvisoryXactLock(tx, `${input.orgId}:${input.requestId}`);
  return (
    await readReplay(tx, { ...input, command: "create", tripId: null, payloadHash }) ??
    { kind: "fresh", payloadHash }
  );
}

export async function storeTripCommand(
  tx: Prisma.TransactionClient,
  input: {
    orgId: string;
    tripId: string;
    requestId: string;
    command: TripCommandName;
    actorUserId: string;
    actorDriverId?: string | null;
    channel?: string;
    deviceId?: string | null;
    clientTimestamp?: Date | null;
    locationLat?: number | null;
    locationLng?: number | null;
    expectedVersion: number | null;
    payloadHash: string;
    receipt: TripMutationReceipt;
    resultDetails?: Prisma.InputJsonObject;
  }
): Promise<void> {
  await tx.tripCommand.create({
    data: {
      orgId: input.orgId,
      tripId: input.tripId,
      requestId: input.requestId,
      command: input.command,
      channel: input.channel ?? "web",
      actorUserId: input.actorUserId,
      actorDriverId: input.actorDriverId ?? null,
      deviceId: input.deviceId ?? null,
      clientTimestamp: input.clientTimestamp ?? null,
      locationLat: input.locationLat ?? null,
      locationLng: input.locationLng ?? null,
      expectedVersion: input.expectedVersion,
      versionAfter: input.receipt.version,
      payloadHash: input.payloadHash,
      result: {
        ...input.receipt,
        ...(input.resultDetails ?? {}),
      } as Prisma.InputJsonObject,
    },
  });
}

export function idempotencyCollision(): TripWriteFailure {
  return {
    ok: false,
    code: "idempotency_collision",
    message: "That request ID was already used for a different Trip action.",
  };
}
