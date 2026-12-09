import "server-only";

import { NextResponse } from "next/server";
import { tripWriteExceptionResponse } from "./http";
import { TripOpportunityWatchError } from "./opportunity-watch-server";

export const TRIP_OPPORTUNITY_PRIVATE_HEADERS = {
  "Cache-Control": "private, no-store",
} as const;

export function privateTripOpportunityResponse(
  response: NextResponse
): NextResponse {
  response.headers.set(
    "Cache-Control",
    TRIP_OPPORTUNITY_PRIVATE_HEADERS["Cache-Control"]
  );
  return response;
}

export function tripOpportunityWatchErrorResponse(
  error: unknown,
  scope: string
): NextResponse {
  if (error instanceof TripOpportunityWatchError) {
    const notFound = ["trip_not_found", "watch_not_found", "alert_not_found"].includes(
      error.code
    );
    return NextResponse.json(
      {
        error: error.message,
        code: `TRIP_OPPORTUNITY_${error.code.toUpperCase()}`,
        ...(error.currentVersion === undefined
          ? {}
          : { currentVersion: error.currentVersion }),
      },
      {
        status: notFound ? 404 : 409,
        headers: TRIP_OPPORTUNITY_PRIVATE_HEADERS,
      }
    );
  }
  return privateTripOpportunityResponse(tripWriteExceptionResponse(error, scope));
}
