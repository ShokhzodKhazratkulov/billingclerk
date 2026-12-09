import "server-only";

import { NextResponse } from "next/server";
import { tripWriteExceptionResponse } from "./http";
import { TripCompensationPolicyError } from "./compensation-policy-server";
import { TripCompensationReadError } from "./compensation-server";

export function tripCompensationExceptionResponse(
  error: unknown,
  scope: string
): NextResponse {
  if (error instanceof TripCompensationReadError) {
    const status = error.code === "trip_not_found"
      ? 404
      : error.code === "trip_not_completed"
        ? 409
        : 422;
    return NextResponse.json(
      { error: error.message, code: error.code, ...(error.details ? { details: error.details } : {}) },
      { status }
    );
  }
  if (error instanceof TripCompensationPolicyError) {
    const status = ["driver_not_found", "policy_not_found"].includes(error.code) ? 404 : 409;
    return NextResponse.json({ error: error.message, code: error.code }, { status });
  }
  return tripWriteExceptionResponse(error, scope);
}
