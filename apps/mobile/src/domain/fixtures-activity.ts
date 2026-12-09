/**
 * The demo ACTIVITY FEED, generated from each load's own facts.
 *
 * THE DEFECT (smoke 2026-09-08, findings 6 and 7). `demoActivityEvents` took a
 * `loadId` and used it for exactly one thing: the row ids. Every string in
 * every row was a constant — so BC-10476 (Baltimore → Charlotte, driver Nina
 * Alvarez, still `Assigned` with nothing signed) rendered BC-10482's feed
 * verbatim: "Pickup inspection signed / No exceptions noted — Marcus Reed" and
 * "Gate 4 confirmed for pickup", a gate that belongs to a Manheim auction on a
 * different lane. The load detail screen therefore contradicted itself in one
 * scroll (Movement said "Evidence due", Activity said signed) AND contradicted
 * the Dispatch list, which credits the load to a different driver.
 *
 * A fixture that is the same for every row is not demo data, it is a screenshot
 * of one row pasted under all of them — and a Simulator matrix walking it
 * proves nothing about the screen that renders it.
 *
 * Split into its own module rather than grown inside `fixtures.ts`, which is at
 * 563 of this repository's 600-line ceiling. A SPLIT, not a bump.
 */
import type { MobileLoad, OperationsActivityEvent } from './types';

/** The dispatcher every demo message comes from — `demoProfile('dispatcher')`
 *  and `demoTeam` agree on this name, and so must the feed. */
const DISPATCHER = 'Sam Torres';

/** The lane's own place names, so a feed cannot quote a facility from another
 *  load. `shortLocation` is not used here: these fixtures already store the
 *  "City, ST" form. */
function origin(load: MobileLoad): string {
  return load.origin ?? 'the pickup';
}

function destination(load: MobileLoad): string {
  return load.destination ?? 'the delivery';
}

/**
 * The dispatch message this load would actually have on it.
 *
 * Taken from the load's OWN notes when it has them — `pickupNotes` is the
 * facility instruction dispatch would have relayed — and from its delay reason
 * when it is at risk. Never a constant: "Gate 4 confirmed for pickup" is a fact
 * about BC-10482 and a fabrication about every other load (C-31).
 */
function dispatchDetail(load: MobileLoad): string {
  if (load.delayReason) return `${load.delayReason} — holding at ${origin(load)}.`;
  if (load.pickupNotes) return load.pickupNotes;
  return `Pickup confirmed at ${origin(load)}.`;
}

/**
 * The activity feed for ONE load, keyed off that load's own lane, driver and
 * phase.
 *
 * PHASE-TRUTHFUL, which is the half that fixes finding 6: a "Pickup inspection
 * signed" row is emitted only when the load's own inspection actually carries a
 * `pickupSignedAt`. A load sitting at `Assigned` gets an assignment row, not a
 * signature it never produced — so Movement's "Evidence due" and the feed
 * cannot disagree on one screen.
 *
 * The actor is ALWAYS the load's own `driver.name` on driver-side rows, which
 * is the half that fixes finding 7: the Dispatch list and the detail screen
 * read the same field, so they cannot credit two different people.
 */
export function demoActivityEvents(load: MobileLoad): OperationsActivityEvent[] {
  const driver = load.driver?.name ?? 'Unassigned';
  const events: OperationsActivityEvent[] = [
    {
      id: `demo-activity-${load.id}-assigned`,
      kind: 'workflow',
      label: 'Assigned to driver',
      detail: `${origin(load)} → ${destination(load)}.`,
      actor: DISPATCHER,
      createdAt: load.pickupDate ?? load.dueDate ?? new Date(0).toISOString(),
    },
    {
      id: `demo-activity-${load.id}-message`,
      kind: 'message',
      label: 'Dispatch message sent',
      detail: dispatchDetail(load),
      actor: DISPATCHER,
      createdAt: load.pickupDate ?? load.dueDate ?? new Date(0).toISOString(),
    },
  ];

  const rows = load.inspections ?? (load.inspection ? [load.inspection] : []);
  const pickupSignedAt = rows.find((row) => row.pickupSignedAt)?.pickupSignedAt;
  const deliverySignedAt = rows.find(
    (row) => row.deliverySignedAt
  )?.deliverySignedAt;

  if (pickupSignedAt) {
    events.push({
      id: `demo-activity-${load.id}-pickup-signed`,
      kind: 'workflow',
      label: 'Pickup inspection signed',
      detail: `${load.vehicleInfo ?? 'Vehicle'} released at ${origin(load)}.`,
      actor: driver,
      createdAt: pickupSignedAt,
    });
  }

  if (load.workflow.state === 'InTransit') {
    events.push({
      id: `demo-activity-${load.id}-checkin`,
      kind: 'location',
      label: 'Check-in recorded',
      detail: `En route to ${destination(load)}.`,
      actor: driver,
      createdAt: load.promisedDeliveryDate ?? pickupSignedAt ?? new Date(0).toISOString(),
    });
  }

  if (deliverySignedAt) {
    events.push({
      id: `demo-activity-${load.id}-delivery-signed`,
      kind: 'workflow',
      label: 'Delivery inspection signed',
      detail: `${load.vehicleInfo ?? 'Vehicle'} delivered to ${destination(load)}.`,
      actor: driver,
      createdAt: deliverySignedAt,
    });
  }

  return events;
}
