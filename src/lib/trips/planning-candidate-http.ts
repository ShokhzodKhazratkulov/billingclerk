import "server-only";

import { NextResponse } from "next/server";
import { tripWriteExceptionResponse } from "./http";
import type { TripPlanningCandidateWriteResult } from "./planning-candidate-contract";

export function privateTripPlanningResponse(response: NextResponse): NextResponse {
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}

export function tripPlanningCandidateWriteResponse(
  result: TripPlanningCandidateWriteResult,
  successStatus = 200
): NextResponse {
  if (result.ok) {
    return NextResponse.json(result.receipt, {
      status: successStatus,
      headers: { "Cache-Control": "private, no-store" },
    });
  }
  const status = result.code === "candidate_not_found" ||
      result.code === "candidate_trip_not_found"
    ? 404
    : result.code === "candidate_location_invalid" ||
        result.code === "candidate_location_not_permanent"
      ? 422
      : result.code === "candidate_cursor_invalid"
        ? 400
        : 409;
  return NextResponse.json(
    {
      error: result.message,
      code: result.code,
      ...(result.currentVersion === undefined ? {} : { currentVersion: result.currentVersion }),
    },
    { status, headers: { "Cache-Control": "private, no-store" } }
  );
}

export function tripPlanningCandidateExceptionResponse(
  error: unknown,
  scope: string
): NextResponse {
  return privateTripPlanningResponse(tripWriteExceptionResponse(error, scope));
}
