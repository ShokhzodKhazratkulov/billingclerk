import "server-only";

import { NextResponse } from "next/server";
import { captureError } from "@/lib/observe";
import { isFkViolation, isUniqueViolation } from "@/lib/prisma-errors";
import type { TripWriteResult } from "./command-store";
import { TripDriverPayDisabledError, TripOperationsDisabledError } from "./settings";

export function tripWriteResponse(
  result: TripWriteResult,
  successStatus = 200
): NextResponse {
  if (result.ok) return NextResponse.json(result.receipt, { status: successStatus });
  const notFound = [
    "trip_not_found",
    "load_not_found",
    "driver_not_found",
    "truck_not_found",
    "trailer_not_found",
    "planning_candidate_not_found",
  ].includes(result.code);
  const unprocessable = [
    "trip_anchor_receipt_invalid",
    "trip_anchor_not_permanent",
  ].includes(result.code);
  return NextResponse.json(
    {
      error: result.message,
      code: result.code,
      ...(result.currentVersion === undefined
        ? {}
        : { currentVersion: result.currentVersion }),
      ...(result.details === undefined ? {} : { details: result.details }),
    },
    { status: notFound ? 404 : unprocessable ? 422 : 409 }
  );
}

export function tripWriteExceptionResponse(error: unknown, scope: string): NextResponse {
  if (error instanceof TripOperationsDisabledError) {
    return NextResponse.json(
      { error: error.message, code: "TRIP_OPERATIONS_DISABLED" },
      { status: 403 }
    );
  }
  if (error instanceof TripDriverPayDisabledError) {
    return NextResponse.json(
      { error: error.message, code: "TRIP_DRIVER_PAY_DISABLED" },
      { status: 403 }
    );
  }
  if (isUniqueViolation(error)) {
    return NextResponse.json(
      { error: "The Trip changed concurrently. Refresh and try again.", code: "TRIP_CONFLICT" },
      { status: 409 }
    );
  }
  if (isFkViolation(error)) {
    return NextResponse.json(
      { error: "A Trip resource changed while this action was being saved.", code: "TRIP_REFERENCE_CHANGED" },
      { status: 409 }
    );
  }
  captureError(error, { scope });
  return NextResponse.json({ error: "Failed to update Trip" }, { status: 500 });
}
