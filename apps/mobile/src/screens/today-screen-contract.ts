import { isActiveDriverWork } from '@billingclerk/shared/mobile/active-work';
import type { MobileDirectWorkLoad } from '@billingclerk/shared/mobile/trip-work-contract';
import { activeLoadsInRouteOrder, inRouteOrder } from '@/domain/load-scope';
import type { MobileLoad } from '@/domain/types';

/**
 * What the driver Today screen decides.
 *
 * Zero React and zero server imports, so `apps/mobile`'s node-only vitest can
 * assert it — `today-screen.tsx` is a `.tsx` the suite never collects, which is
 * how a badge tone stayed wrong through a whole Simulator matrix.
 */

/** The tones `ScreenIdentityHeader` accepts. Structural rather than imported so
 *  this module keeps no path into a component file. */
export type IdentityBadgeTone = 'success' | 'action' | 'neutral';

export interface AvailabilityBadge {
  label: string;
  tone: IdentityBadgeTone;
}

/**
 * The driver's live dispatch availability, as a label AND a tone.
 *
 * `ScreenIdentityHeader` defaults `badgeTone` to 'success'. `today-screen.tsx`
 * passed only the label, so "Off duty" and "On route" both rendered with the
 * green dot the spec reserves for terminal-good (§4) — the badge said the
 * opposite of the driver's own state. The two are decided together here so a
 * caller cannot supply one without the other.
 *
 * `On route` is the fallback for a legacy profile with no availability block:
 * it is a working state, not a good one, so it takes the neutral tone rather
 * than claiming a status the payload never carried.
 */
export function driverAvailabilityBadge(
  status: 'Available' | 'OnLoad' | 'OffDuty' | null | undefined
): AvailabilityBadge {
  if (status === 'Available') return { label: 'Available', tone: 'success' };
  if (status === 'OffDuty') return { label: 'Off duty', tone: 'neutral' };
  return { label: 'On route', tone: 'neutral' };
}

/**
 * WHAT THE DRIVER'S QUEUE CONTAINS — the ONE membership answer on this screen.
 *
 * Today used to compute three: `activeLoadsInRouteOrder(loads)` keyed on
 * `Load.status`, `directWorkLoads` keyed on `LoadWorkflow.state`, and their
 * INTERSECTION. Whatever the first two disagreed about was rendered as an
 * "Assigned work found" card and a set of Route-queue rows whose only action
 * was a refresh that recomputed the same disagreement, while the section
 * counter counted the second list — so the screen looked self-consistent and
 * nothing on it could be opened (D-2026-0908-33).
 *
 * Now the /work snapshot is the single membership authority and `loads` is
 * joined to it for DISPLAY FIELDS ONLY. `isActiveDriverWork` is the same
 * function the API applies before it emits the rows.
 */
export interface DriverQueueEntry {
  id: string;
  loadNumber: string | null;
  origin: string;
  destination: string;
  /** `DriverWorkflowView.state` — decides which end of the lane is next. */
  workflowState: string;
  actionLabel: string | null;
  vehicleLabel: string | null;
  vehicleCount: number;
  isCod: boolean;
  /**
   * The richer loads-API record when that payload carries this load. DISPLAY
   * ONLY: it may be null (the two reads cap at the same size but can still
   * land either side of a write, and one may be serving a cached snapshot),
   * and a null here must never remove a row from the queue.
   */
  load: MobileLoad | null;
}

/** The workflow states whose next physical stop is the DELIVERY end. */
const DELIVERY_LEG_STATES = new Set([
  'InTransit',
  'DeliveryArrived',
  'DeliveryInspected',
  'Completed',
]);

export function isDeliveryLeg(workflowState: string): boolean {
  return DELIVERY_LEG_STATES.has(workflowState);
}

/** Where the driver physically goes next for this entry. */
export function queueEntryPlace(entry: DriverQueueEntry): string {
  return isDeliveryLeg(entry.workflowState) ? entry.destination : entry.origin;
}

function entryFromLoad(load: MobileLoad): DriverQueueEntry {
  return {
    id: load.id,
    loadNumber: load.loadNumber,
    origin: load.origin,
    destination: load.destination,
    workflowState: load.workflow.state,
    actionLabel: load.workflow.nextActionLabel,
    vehicleLabel: load.vehicleInfo,
    vehicleCount: load.vehicles.length,
    isCod: load.isCod,
    load,
  };
}

function entryFromDirectWork(
  work: MobileDirectWorkLoad,
  load: MobileLoad | null
): DriverQueueEntry {
  return {
    id: work.id,
    loadNumber: work.loadNumber,
    origin: work.origin,
    destination: work.destination,
    workflowState: work.workflow.state,
    actionLabel: work.workflow.nextActionLabel,
    vehicleLabel: load?.vehicleInfo ?? null,
    vehicleCount: work.vehicles.length,
    isCod: load?.isCod ?? work.cod.required,
    load,
  };
}

export function driverQueue(input: {
  directWorkLoads: readonly MobileDirectWorkLoad[];
  loads: readonly MobileLoad[];
  isDemo: boolean;
}): DriverQueueEntry[] {
  // The demo engine seeds loads and no /work snapshot, so demo — and ONLY demo
  // — still derives membership from `Load.status`. Every real session takes the
  // direct-work branch.
  if (input.isDemo) {
    return activeLoadsInRouteOrder(input.loads).map(entryFromLoad);
  }
  const byId = new Map(input.loads.map((load) => [load.id, load]));
  return inRouteOrder(
    input.directWorkLoads.filter((work) =>
      isActiveDriverWork({
        status: work.status,
        workflowState: work.workflow.state,
      })
    )
  ).map((work) => entryFromDirectWork(work, byId.get(work.id) ?? null));
}
