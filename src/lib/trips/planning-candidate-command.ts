import "server-only";

import type { Prisma } from "@prisma/client";
import { takeAdvisoryXactLock } from "@/lib/advisory-lock";
import { hashTripCommandIntent } from "./command-store";
import {
  type TripPlanningCandidateCommand,
  type TripPlanningCandidateReceipt,
} from "./planning-candidate-contract";

type BeginResult =
  | { kind: "fresh"; payloadHash: string }
  | { kind: "replay"; receipt: TripPlanningCandidateReceipt }
  | { kind: "collision" };

const EFFECTS = [
  "created",
  "updated",
  "attached",
  "detached",
  "dismissed",
] as const;

function parseReceipt(value: Prisma.JsonValue): TripPlanningCandidateReceipt | null {
  if (!value || Array.isArray(value) || typeof value !== "object") return null;
  const row = value as Record<string, Prisma.JsonValue>;
  if (
    typeof row.candidateId !== "string" ||
    !["Active", "Dismissed"].includes(String(row.status)) ||
    typeof row.version !== "number" ||
    !Number.isSafeInteger(row.version) ||
    row.version < 1 ||
    !(row.tripId === null || typeof row.tripId === "string") ||
    typeof row.effect !== "string" ||
    !EFFECTS.includes(row.effect as (typeof EFFECTS)[number])
  ) return null;
  return {
    candidateId: row.candidateId,
    status: row.status as TripPlanningCandidateReceipt["status"],
    version: row.version,
    tripId: row.tripId,
    effect: row.effect as TripPlanningCandidateReceipt["effect"],
  };
}

export async function takeTripPlanningCandidateLock(
  tx: Prisma.TransactionClient,
  orgId: string,
  candidateId: string
): Promise<void> {
  await takeAdvisoryXactLock(tx, `${orgId}:trip-planning-candidate:${candidateId}`);
}

export async function beginTripPlanningCandidateCommand(
  tx: Prisma.TransactionClient,
  input: {
    orgId: string;
    candidateId: string | null;
    requestId: string;
    command: TripPlanningCandidateCommand;
    payload: unknown;
  }
): Promise<BeginResult> {
  const payloadHash = hashTripCommandIntent(
    `trip_planning_candidate.${input.command}`,
    input.candidateId,
    input.payload
  );
  await takeAdvisoryXactLock(
    tx,
    `${input.orgId}:trip-planning-candidate-request:${input.requestId}`
  );
  const existing = await tx.tripPlanningCandidateCommand.findFirst({
    where: { orgId: input.orgId, requestId: input.requestId },
    select: { candidateId: true, command: true, payloadHash: true, result: true },
  });
  if (!existing) return { kind: "fresh", payloadHash };
  if (
    existing.command !== input.command ||
    existing.payloadHash !== payloadHash ||
    (input.candidateId !== null && existing.candidateId !== input.candidateId)
  ) return { kind: "collision" };
  const receipt = parseReceipt(existing.result);
  return receipt ? { kind: "replay", receipt } : { kind: "collision" };
}

export async function storeTripPlanningCandidateCommand(
  tx: Prisma.TransactionClient,
  input: {
    orgId: string;
    requestId: string;
    command: TripPlanningCandidateCommand;
    actorUserId: string;
    expectedVersion: number | null;
    payloadHash: string;
    receipt: TripPlanningCandidateReceipt;
  }
): Promise<void> {
  await tx.tripPlanningCandidateCommand.create({
    data: {
      orgId: input.orgId,
      candidateId: input.receipt.candidateId,
      requestId: input.requestId,
      command: input.command,
      payloadHash: input.payloadHash,
      expectedVersion: input.expectedVersion,
      versionAfter: input.receipt.version,
      result: input.receipt as unknown as Prisma.InputJsonObject,
      actorUserId: input.actorUserId,
    },
  });
}

export function planningCandidateIdempotencyCollision() {
  return {
    ok: false as const,
    code: "idempotency_collision" as const,
    message: "That request ID was already used for a different planning-candidate action.",
  };
}
