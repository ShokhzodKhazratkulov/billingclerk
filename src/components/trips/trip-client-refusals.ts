/**
 * Client-side rendering of Trip write refusals and Trip drawer header state.
 *
 * ZERO SERVER IMPORTS (C-8): only `request-json` (a browser fetch helper) is
 * pulled in, so every `"use client"` Trip surface can import this.
 *
 * Why this exists: every Trip write route answers a refusal with a 409/404 and
 * a HUMAN sentence (`src/lib/trips/http.ts` -> `{ error, code }`), and
 * `requestJson` already turns that into a `RequestJsonError` carrying the
 * sentence. The gap was purely presentational — the Trip drawer's execution
 * panel dropped `mutation.error` on the floor, leaving a transient corner toast
 * as the ONLY channel for e.g. `trip_custody_blocked`, next to a button that
 * simply looked dead. The refusal now renders where the action was taken.
 */
import { RequestJsonError } from "@/lib/hooks/request-json";

export type TripRefusal = {
  /** The server's own sentence — never paraphrased, never swallowed. */
  message: string;
  /** Structured refusal code when the server sent one (e.g. trip_custody_blocked). */
  code: string | null;
  status: number | null;
};

const UNKNOWN_REFUSAL = "This Trip action failed. Refresh the Trip and try again.";

export function tripRefusal(error: unknown): TripRefusal | null {
  if (!error) return null;
  if (error instanceof RequestJsonError) {
    return {
      message: error.message.trim() || UNKNOWN_REFUSAL,
      code: error.code,
      status: error.status,
    };
  }
  if (error instanceof Error) {
    return { message: error.message.trim() || UNKNOWN_REFUSAL, code: null, status: null };
  }
  return { message: UNKNOWN_REFUSAL, code: null, status: null };
}

/** First refusal across several concurrent Trip mutations (one shared notice). */
export function firstTripRefusal(errors: readonly unknown[]): TripRefusal | null {
  for (const error of errors) {
    const refusal = tripRefusal(error);
    if (refusal) return refusal;
  }
  return null;
}

/**
 * HS-9: an invalid deep link (`/trips?trip=nonexistent`) resolves the detail
 * query to a 404 while the drawer header stayed pinned on "Loading…" forever.
 * The header must report the same reality the body does.
 */
export function tripDrawerHeading(state: {
  tripNumber: string | null | undefined;
  error: unknown;
}): string {
  if (state.tripNumber) return state.tripNumber;
  const refusal = tripRefusal(state.error);
  if (!refusal) return "Loading…";
  return refusal.status === 404 ? "Trip not found" : "Trip unavailable";
}
