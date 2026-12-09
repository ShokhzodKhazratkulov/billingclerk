/**
 * Native Trip execution wire contract.
 *
 * ZERO SERVER IMPORTS (C-8). The Expo client imports this module directly.
 * The server remains the only executor; this contract only names the commands
 * the native durable outbox may send and validates the receipt it receives.
 */
import { z } from "zod";

export const MOBILE_TRIP_EXECUTION_COMMANDS = [
  "acknowledge",
  "start",
  "arrive_stop",
  "depart_stop",
  "pickup_movement",
  "deliver_movement",
] as const;

export type MobileTripExecutionCommand =
  (typeof MOBILE_TRIP_EXECUTION_COMMANDS)[number];

export const MOBILE_TRIP_EXECUTION_EFFECTS = [
  "acknowledged",
  "started",
  "stop_arrived",
  "stop_departed",
  "movement_picked_up",
  "movement_delivered",
  "all_delivered",
] as const;

export const MOBILE_TRIP_EXECUTION_RESULT_STATUSES = [
  "Released",
  "InProgress",
  "AllDelivered",
] as const;

type MobileTripExecutionEffect =
  (typeof MOBILE_TRIP_EXECUTION_EFFECTS)[number];
type MobileTripExecutionResultStatus =
  (typeof MOBILE_TRIP_EXECUTION_RESULT_STATUSES)[number];

interface MobileTripExecutionOutcome {
  effect: MobileTripExecutionEffect;
  statuses: readonly MobileTripExecutionResultStatus[];
}

/** Canonical command semantics shared by the server receipt and native replay. */
export const MOBILE_TRIP_EXECUTION_OUTCOMES = {
  acknowledge: [
    { effect: "acknowledged", statuses: ["Released", "InProgress"] },
  ],
  start: [{ effect: "started", statuses: ["InProgress"] }],
  arrive_stop: [{ effect: "stop_arrived", statuses: ["InProgress"] }],
  depart_stop: [{ effect: "stop_departed", statuses: ["InProgress"] }],
  pickup_movement: [
    { effect: "movement_picked_up", statuses: ["InProgress"] },
  ],
  deliver_movement: [
    { effect: "movement_delivered", statuses: ["InProgress"] },
    { effect: "all_delivered", statuses: ["AllDelivered"] },
  ],
} as const satisfies Record<
  MobileTripExecutionCommand,
  readonly MobileTripExecutionOutcome[]
>;

export const mobileTripExecutionReceiptSchema = z
  .object({
    tripId: z.string().trim().min(1).max(191),
    tripNumber: z.string().trim().min(1).max(191),
    status: z.enum(MOBILE_TRIP_EXECUTION_RESULT_STATUSES),
    version: z.number().int().nonnegative(),
    effect: z.enum(MOBILE_TRIP_EXECUTION_EFFECTS),
    subjectId: z.string().trim().min(1).max(191).optional(),
  })
  .strict();

export type MobileTripExecutionReceipt = z.infer<
  typeof mobileTripExecutionReceiptSchema
>;

export function mobileTripExecutionOutcomeMatches(
  command: MobileTripExecutionCommand,
  receipt: Pick<MobileTripExecutionReceipt, "effect" | "status">
): boolean {
  const outcomes: readonly MobileTripExecutionOutcome[] =
    MOBILE_TRIP_EXECUTION_OUTCOMES[command];
  return outcomes.some(
    (outcome) =>
      outcome.effect === receipt.effect &&
      outcome.statuses.includes(receipt.status)
  );
}

export interface MobileTripExecutionScope {
  tripId: string;
  /** Present only for stop commands. */
  stopId: string | null;
  /** Present only for movement commands. */
  movementId: string | null;
  /** Present for movement commands so cross-queue COD gates stay load-scoped. */
  loadId: string | null;
}

export function mobileTripMovementKey(
  tripId: string,
  movementId: string,
  phase: "Pickup" | "Delivery"
): string {
  return `${tripId}:${movementId}:${phase}`;
}

export function mobileTripExecutionTarget(
  command: MobileTripExecutionCommand,
  scope: MobileTripExecutionScope
): string | null {
  if (command === "arrive_stop" || command === "depart_stop") {
    return scope.stopId;
  }
  if (command === "pickup_movement" || command === "deliver_movement") {
    return scope.movementId;
  }
  return null;
}
