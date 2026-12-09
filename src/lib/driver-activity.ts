/**
 * Phase D — driver activity feed (ship.cars per-day activity study). There is NO
 * activity table: execution timestamps confirm pickup and delivery; schedule
 * dates provide explicitly unconfirmed plans. A load yields up to two events,
 * sorted newest-first and capped.
 *
 * Pure assembly: loads in → events out. No DB, no I/O, no dates-as-strings math
 * beyond the day-grouping key, which reuses formatDateUTC so a rendered day can
 * never disagree with the app's UTC day authority (date-utils).
 */
import { formatDateUTC } from "@/lib/date-utils";

/** The minimal load shape the feed reads — a structural subset of Prisma's Load
 *  so callers can pass rows straight from a findMany select. */
export interface ActivityLoad {
  id: string;
  loadNumber: string | null;
  origin: string;
  destination: string;
  pickupDate: Date | string | null;
  deliveryDate: Date | string | null;
  status?: string;
  driverWorkflow?: { inTransitAt: Date | string | null; completedAt: Date | string | null } | null;
  tripLoads?: { movements: { pickedUpAt: Date | string | null; deliveredAt: Date | string | null }[] }[];
}

export type ActivityKind = "picked_up" | "delivered";

export interface ActivityEvent {
  kind: ActivityKind;
  confirmed: boolean;
  loadId: string;
  loadNumber: string | null;
  /** origin for a pickup, destination for a delivery. */
  location: string;
  /** the event's instant (pickupDate or deliveryDate). */
  date: Date;
  /** stable UTC day key ("Jul 1, 2026") for grouping consecutive events. */
  dayKey: string;
}

/** Coerce a nullable Date|string to a valid Date, or null if absent/unparseable
 *  (a stored Invalid Date must not surface as an event). */
function toDate(v: Date | string | null | undefined): Date | null {
  if (!v) return null;
  const d = v instanceof Date ? v : new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

const DAY_KEY_OPTS: Intl.DateTimeFormatOptions = {
  year: "numeric",
  month: "short",
  day: "numeric",
};

/**
 * Build the activity feed for one driver's loads.
 *  - both dates present on a load → two events (pickup + delivery)
 *  - a null/unparseable date → that event is skipped
 *  - sorted by date descending (newest first)
 *  - capped at `limit` (default 50) AFTER sorting, so the newest survive
 */
export function buildDriverActivity(
  loads: ActivityLoad[],
  limit = 50,
  now = Date.now(),
): ActivityEvent[] {
  const events: ActivityEvent[] = [];
  for (const load of loads) {
    if (load.status === "Cancelled") continue;
    const completed = (kind: "pickup" | "delivery"): Date | null => {
      const trips = load.tripLoads ?? [];
      const movements = trips.flatMap((trip) => trip.movements);
      const dates = trips.length > 0
        ? movements.map((movement) => toDate(kind === "pickup" ? movement.pickedUpAt : movement.deliveredAt))
        : [toDate(kind === "pickup" ? load.driverWorkflow?.inTransitAt : load.driverWorkflow?.completedAt)];
      if (dates.length === 0 || dates.some((date) => date === null || date.getTime() > now)) return null;
      return new Date(Math.max(...dates.map((date) => date!.getTime())));
    };
    const actualPickup = completed("pickup");
    const actualDelivery = completed("delivery");
    const pickup = actualPickup ?? toDate(load.pickupDate);
    if (pickup) {
      events.push({
        kind: "picked_up",
        confirmed: actualPickup !== null,
        loadId: load.id,
        loadNumber: load.loadNumber,
        location: load.origin,
        date: pickup,
        dayKey: formatDateUTC(pickup, DAY_KEY_OPTS),
      });
    }
    const delivery = actualDelivery ?? toDate(load.deliveryDate);
    if (delivery) {
      events.push({
        kind: "delivered",
        confirmed: actualDelivery !== null,
        loadId: load.id,
        loadNumber: load.loadNumber,
        location: load.destination,
        date: delivery,
        dayKey: formatDateUTC(delivery, DAY_KEY_OPTS),
      });
    }
  }
  events.sort((a, b) => b.date.getTime() - a.date.getTime());
  return limit >= 0 ? events.slice(0, limit) : events;
}
