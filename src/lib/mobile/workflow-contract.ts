/**
 * Driver golden-path contract shared by the native client and server.
 *
 * ZERO SERVER IMPORTS (C-8): the React Native app imports this module. Keep it
 * limited to constants, types, and pure functions.
 */

export const DRIVER_WORKFLOW_STATES = [
  "Assigned",
  "Acknowledged",
  "PickupArrived",
  "VinVerified",
  "PickupInspected",
  "InTransit",
  "DeliveryArrived",
  "DeliveryInspected",
  "Completed",
  "Cancelled",
] as const;

export type DriverWorkflowState = (typeof DRIVER_WORKFLOW_STATES)[number];
export type DriverInspectionMode = "native" | "external";

export const DRIVER_WORKFLOW_COMMANDS = [
  "acknowledge",
  "arrive-pickup",
  "validate-vin",
  "confirm-pickup-inspection",
  "start-transit",
  "arrive-delivery",
  "confirm-delivery-inspection",
  "complete",
] as const;

export type DriverWorkflowCommand = (typeof DRIVER_WORKFLOW_COMMANDS)[number];

export const WORKFLOW_TRANSITIONS: Record<
  DriverWorkflowCommand,
  { from: DriverWorkflowState; to: DriverWorkflowState }
> = {
  acknowledge: { from: "Assigned", to: "Acknowledged" },
  "arrive-pickup": { from: "Acknowledged", to: "PickupArrived" },
  "validate-vin": { from: "PickupArrived", to: "VinVerified" },
  "confirm-pickup-inspection": { from: "VinVerified", to: "PickupInspected" },
  "start-transit": { from: "PickupInspected", to: "InTransit" },
  "arrive-delivery": { from: "InTransit", to: "DeliveryArrived" },
  "confirm-delivery-inspection": {
    from: "DeliveryArrived",
    to: "DeliveryInspected",
  },
  complete: { from: "DeliveryInspected", to: "Completed" },
};

export const WORKFLOW_ACTION_LABELS: Record<DriverWorkflowCommand, string> = {
  acknowledge: "Acknowledge assignment",
  "arrive-pickup": "Mark pickup arrival",
  "validate-vin": "Validate VIN",
  "confirm-pickup-inspection": "Complete pickup inspection",
  "start-transit": "Start transit",
  "arrive-delivery": "Mark delivery arrival",
  "confirm-delivery-inspection": "Complete delivery inspection",
  complete: "Complete load",
};

const ORDERED_ACTIVE_STATES = DRIVER_WORKFLOW_STATES.slice(0, -2);

/** External inspections live with the broker. These record movement only. */
const EXTERNAL_ACTIONS: Partial<Record<DriverWorkflowState, DriverWorkflowCommand>> = {
  Assigned: "arrive-pickup",
  Acknowledged: "arrive-pickup",
  PickupArrived: "start-transit",
  InTransit: "arrive-delivery",
  DeliveryArrived: "complete",
};
const EXTERNAL_LABELS: Partial<Record<DriverWorkflowCommand, string>> = {
  "arrive-pickup": "Arrived at pickup", "start-transit": "Picked up",
  "arrive-delivery": "Arrived at delivery", complete: "Delivered",
};

/**
 * The nine states that form ONE linear chain, in order. `Cancelled` is off it.
 */
const CHAINED_STATES: readonly DriverWorkflowState[] =
  DRIVER_WORKFLOW_STATES.filter((state) => state !== "Cancelled");

/**
 * Position on the chain, or -1 for `Cancelled`.
 *
 * Shared because TWO different consumers have to compare states and must not
 * disagree: the driver outbox's merged view, and the inspection queue's refusal
 * classifier — which needs it to tell a refusal from AHEAD of a command's
 * requirement (no retry can ever succeed) from one from BEHIND it (a retry
 * succeeds the moment the missing step lands). Those two answers are opposite,
 * and a second, private ordering is how they would come to differ.
 *
 * -1 for `Cancelled` is deliberate and every caller must treat it as "not
 * comparable" rather than "before everything": a cancelled load is off the
 * chain, not early on it.
 */
export function workflowStateOrdinal(state: DriverWorkflowState): number {
  return CHAINED_STATES.indexOf(state);
}

/**
 * The composite commands `complete-pickup` / `complete-delivery` were declared
 * here and are RETIRED. Owner decision 2026-08-16. Do not re-add them.
 *
 * They were additive to the contract and never built on the server: the request
 * handler validates with `z.enum(DRIVER_WORKFLOW_COMMANDS)` — the eight legacy
 * names — and no composite executor ever existed in `src/`. Sending one 400s,
 * and the mobile outbox classifies a 400 as `blocked` with
 * `nextAttemptAt: null`, terminal for the life of the install, because the only
 * revival path requires `http_409`/`http_422`. That combination reached a
 * merged branch once already, and the A9 back-fill releases pre-upgrade drivers'
 * queued confirms — so shipping it would have converted their working money
 * command into a permanent corpse, in exactly the population the migration was
 * written to protect.
 *
 * A name declared in a shared contract reads as available. Leaving these here
 * unbuilt meant every author had to rediscover the same landmine, so the fix is
 * to delete the names rather than document them. The Stop Closeout sends the
 * legacy confirm pair through `stopConfirmCommand`, which is proven and has one
 * owner.
 *
 * If a single atomic stop-completion command is ever wanted, it arrives WITH its
 * server half — schema, executor, `complete` side effects and a replay-success
 * path — as one slice, or not at all.
 */

export interface DriverWorkflowView {
  state: DriverWorkflowState;
  nextCommand: DriverWorkflowCommand | null;
  nextActionLabel: string | null;
  completedSteps: number;
  totalSteps: number;
  vehicleId: string | null;
}

export function nextWorkflowCommand(
  state: DriverWorkflowState,
  mode: DriverInspectionMode = "native"
): DriverWorkflowCommand | null {
  if (mode === "external") return EXTERNAL_ACTIONS[state] ?? null;
  const entry = Object.entries(WORKFLOW_TRANSITIONS).find(
    ([, transition]) => transition.from === state
  );
  return (entry?.[0] as DriverWorkflowCommand | undefined) ?? null;
}

export function workflowView(
  state: DriverWorkflowState,
  vehicleId: string | null,
  mode: DriverInspectionMode = "native"
): DriverWorkflowView {
  const nextCommand = nextWorkflowCommand(state, mode);
  if (mode === "external") {
    const steps: Partial<Record<DriverWorkflowState, number>> = {
      Assigned: 0, Acknowledged: 0, PickupArrived: 1, InTransit: 2,
      DeliveryArrived: 3, Completed: 4,
    };
    return {
      state, nextCommand,
      nextActionLabel: nextCommand ? EXTERNAL_LABELS[nextCommand] ?? null : null,
      completedSteps: steps[state] ?? 0, totalSteps: 4, vehicleId,
    };
  }
  const index = ORDERED_ACTIVE_STATES.indexOf(state);
  const completedSteps =
    state === "Completed"
      ? DRIVER_WORKFLOW_COMMANDS.length
      : state === "Cancelled"
        ? 0
        : Math.max(0, index);
  return {
    state,
    nextCommand,
    nextActionLabel: nextCommand ? WORKFLOW_ACTION_LABELS[nextCommand] : null,
    completedSteps,
    totalSteps: DRIVER_WORKFLOW_COMMANDS.length,
    vehicleId,
  };
}

export function initialWorkflowState(input: {
  loadStatus: string;
  pickupSignedAt?: Date | string | null;
}): DriverWorkflowState {
  if (input.loadStatus === "Delivered") return "Completed";
  if (input.loadStatus === "Cancelled") return "Cancelled";
  if (input.loadStatus === "InTransit") return "InTransit";
  if (input.pickupSignedAt) return "PickupInspected";
  return "Assigned";
}

export function transitionWorkflow(
  state: DriverWorkflowState,
  command: DriverWorkflowCommand,
  mode: DriverInspectionMode = "native"
):
  | { ok: true; state: DriverWorkflowState }
  | { ok: false; expected: DriverWorkflowState } {
  const transition = WORKFLOW_TRANSITIONS[command];
  if (mode === "external") {
    // Acknowledgement remains compatible, but the visible external path has four actions.
    if (command === "acknowledge" && state === "Assigned") {
      return { ok: true, state: "Acknowledged" };
    }
    if (EXTERNAL_ACTIONS[state] === command) return { ok: true, state: transition.to };
    const expected: Partial<Record<DriverWorkflowCommand, DriverWorkflowState>> = {
      "arrive-pickup": "Assigned", "start-transit": "PickupArrived",
      "arrive-delivery": "InTransit", complete: "DeliveryArrived",
    };
    return { ok: false, expected: expected[command] ?? transition.from };
  }
  return state === transition.from
    ? { ok: true, state: transition.to }
    : { ok: false, expected: transition.from };
}
