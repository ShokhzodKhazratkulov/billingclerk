/**
 * ONE definition of "the driver's active work".
 *
 * ZERO SERVER IMPORTS (C-8). `apps/mobile` imports this file directly as
 * `@billingclerk/shared/mobile/active-work`, so the phone and the API decide
 * membership with the same code rather than with two lists that agree until
 * they don't. Keep it type-only against `../trips/vocabulary`: importing that
 * module's VALUES would pull `zod` into the Expo bundle for no reason.
 *
 * WHY THIS MODULE EXISTS (D-2026-0908-33). Four hand-maintained trip-status
 * predicates shipped at once and no two agreed:
 *   1. ["Released","InProgress","AllDelivered","Completed"] — the loads route
 *      AND the native workflow write refusal, spelled out twice;
 *   2. ["Ready","Released","InProgress","AllDelivered"] — the /work snapshot;
 *   3. every non-terminal Trip status — PTI's trip branch;
 *   4. "any TripLoad membership at all" — PTI's direct branch.
 * A load on a Completed trip was therefore excluded from /loads and INCLUDED by
 * /work, and the Today screen rendered the difference as two Route-queue rows
 * the driver could not open, over a box saying "Assigned work found" whose
 * tap-to-refresh recomputed the same disagreement. Every list here is exported
 * from this file and asserted by `active-work.guard.test.ts`.
 */
import type { TripStatus } from "../trips/vocabulary";

/**
 * The Trip states that OWN a driver's freight. A Load on a Trip in one of these
 * states is executed through the Trip ledger and is never also Direct work.
 *
 * `Completed` is in the set on purpose. The office close does not hand the
 * freight back to the driver as loose Direct work — `workflow-server` refuses
 * every direct command on such a load with `trip_owned`, so any surface that
 * listed it would be offering an action the server cannot accept.
 * `Ready` is in the set for the mirror reason: dispatch has already committed
 * the load to a Trip, so it must not be worked twice.
 */
export const ACTIVE_WORK_TRIP_STATUSES = [
  "Ready",
  "Released",
  "InProgress",
  "AllDelivered",
  "Completed",
] as const satisfies readonly TripStatus[];

export type ActiveWorkTripStatus = (typeof ACTIVE_WORK_TRIP_STATUSES)[number];

/**
 * The Trips the native workspace SHOWS and lets the driver act on — ownership
 * minus `Completed`, because a closed Trip is a record, not a workspace.
 *
 * Spelled as its own tuple rather than a `.filter()` so it keeps a literal
 * tuple type (the wire schema does `z.enum(...)` on it). `active-work.test.ts`
 * proves the derivation instead: this list must equal
 * `ACTIVE_WORK_TRIP_STATUSES` minus `Completed`, so a new Trip status cannot be
 * added to one and forgotten in the other.
 */
export const NATIVE_TRIP_WORKSPACE_STATUSES = [
  "Ready",
  "Released",
  "InProgress",
  "AllDelivered",
] as const satisfies readonly ActiveWorkTripStatus[];

export type NativeTripWorkspaceStatus =
  (typeof NATIVE_TRIP_WORKSPACE_STATUSES)[number];

/**
 * The Trip states that can still name the rig a driver pre-trips.
 *
 * Deliberately NOT the ownership set: PTI asks "is this Trip executable
 * equipment?", not "who owns this freight?". `Planning` counts (dispatch has
 * already named the truck), `Completed` does not (a closed run no longer
 * describes today's rig). This is the one place that difference is written
 * down; before it existed, PTI kept a fourth private list.
 */
export const PTI_EQUIPMENT_TRIP_STATUSES = [
  "Planning",
  "Ready",
  "Released",
  "InProgress",
  "AllDelivered",
] as const satisfies readonly TripStatus[];

/**
 * Terminal `Load.status`. The coarse status is the AUTHORITY on whether work is
 * finished: four writers set it (`src/app/api/loads` PATCH, the Driver TMA
 * deliver route, Trip execution, and the native workflow), and only the last of
 * those also advances the `LoadWorkflow` row. A load closed from the office
 * therefore keeps a non-terminal workflow row forever, and nothing reconciles
 * it — so `Delivered`/`Cancelled` must be able to close a stale workflow row,
 * never the other way round.
 */
export const CLOSED_LOAD_STATUSES = ["Delivered", "Cancelled"] as const;

/** Terminal `LoadWorkflow.state` for the driver's own execution row. */
export const CLOSED_WORKFLOW_STATES = ["Completed", "Cancelled"] as const;

/**
 * Both mobile work reads cap the active page at the same size, so /loads and
 * /work cannot select different 200 rows for the same driver.
 */
export const ACTIVE_WORK_PAGE_SIZE = 200;

export interface DriverWorkMembership {
  /** `Load.status`. */
  status: string;
  /** `LoadWorkflow.state` for THIS driver, or null/undefined when no row exists. */
  workflowState?: string | null;
}

/**
 * Is this load still the driver's active work?
 *
 * Both terms are required. Status alone leaves a Cancelled workflow row on
 * screen; workflow state alone is what put two undismissable rows on Maruf's
 * Today for two months.
 */
export function isActiveDriverWork(work: DriverWorkMembership): boolean {
  const closedByStatus = (CLOSED_LOAD_STATUSES as readonly string[]).includes(
    work.status
  );
  const closedByWorkflow =
    typeof work.workflowState === "string" &&
    (CLOSED_WORKFLOW_STATES as readonly string[]).includes(work.workflowState);
  return !closedByStatus && !closedByWorkflow;
}
