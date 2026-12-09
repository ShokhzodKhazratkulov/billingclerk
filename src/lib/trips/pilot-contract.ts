/** Client-safe wire contract for the falsifiable four-week Trip pilot. */
import { z } from "zod";

export const TRIP_PILOT_SURFACES = ["TripBoard", "DispatchWeek"] as const;
export type TripPilotSurface = (typeof TRIP_PILOT_SURFACES)[number];

export const tripPilotEventSchema = z.object({
  eventId: z.string().uuid(),
  surface: z.enum(TRIP_PILOT_SURFACES),
}).strict();
export type TripPilotEventInput = z.infer<typeof tripPilotEventSchema>;

export type TripPilotGateStatus = "not_started" | "collecting" | "pass" | "abort";

export interface TripPilotSummary {
  status: TripPilotGateStatus;
  windowStart: string | null;
  windowEnd: string | null;
  observedThrough: string | null;
  daysObserved: number;
  medianLoadsPerTrip: number | null;
  adoption: number | null;
  multiLoadDriverDays: number;
  tripDriverDays: number;
  tripBoardUserDays: number;
  dispatchWeekUserDays: number;
  revertedToWeekBoard: boolean;
  failures: Array<"median_loads" | "adoption" | "week_board_reversion" | "no_usage">;
}
