import { dayNumberUTC, mondayUTC } from "./date-utils";

export type NewLoadPlacement =
  | { kind: "visible" }
  | { kind: "holding" }
  | { kind: "other-week"; weekMonday: Date };

/** Decide where a freshly-created load is discoverable from the open week. */
export function classifyNewLoadPlacement(
  pickupDate: string | null,
  openWeekMonday: Date
): NewLoadPlacement {
  if (!pickupDate) return { kind: "holding" };
  const pickup = new Date(pickupDate);
  if (Number.isNaN(pickup.getTime())) return { kind: "holding" };
  const offset = dayNumberUTC(pickup) - dayNumberUTC(openWeekMonday);
  return offset >= 0 && offset <= 6
    ? { kind: "visible" }
    : { kind: "other-week", weekMonday: mondayUTC(pickup) };
}
