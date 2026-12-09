import "server-only";

import { NextRequest, NextResponse } from "next/server";
import { captureError } from "@/lib/observe";
import { checkRateLimit, rateLimitedResponse } from "@/lib/rate-limit";
import { requireRole } from "@/lib/require-role";
import { withOrg } from "@/lib/with-org";
import {
  readTripRouteSourceTx,
  revalidateTripRouteSourceTx,
  TripRoutePlanError,
  type TripRouteSource,
} from "./route-plan-server";

export type TripRouteParams = Promise<{ id: string }>;

interface TripRouteGetOptions<TResult> {
  calculate: (source: TripRouteSource, signal: AbortSignal) => Promise<TResult>;
  captureScope: string;
  failureMessage: string;
  providerRequestCost: (source: TripRouteSource) => number;
}

export function tripRouteExpectedVersion(request: NextRequest): number | null {
  const raw = request.nextUrl.searchParams.get("version");
  if (raw == null || !/^\d+$/.test(raw)) return null;
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

export function tripRouteErrorResponse(error: TripRoutePlanError): NextResponse {
  const status = error.code === "trip_route_stale" ||
    error.code === "trip_route_not_planning"
    ? 409
    : error.code === "trip_route_optimization_impossible" ||
        error.code === "trip_route_optimization_too_large" ||
        error.code === "trip_route_too_large"
      ? 422
      : error.code === "mapbox_not_configured" ||
          error.code === "mapbox_token_rejected"
        ? 503
        : 502;
  return NextResponse.json(
    { error: error.message, code: error.code.toUpperCase() },
    { status }
  );
}

/** Shared safety envelope for both paid Trip routing reads. */
export async function handleTripRouteGet<TResult>(
  request: NextRequest,
  params: TripRouteParams,
  options: TripRouteGetOptions<TResult>
): Promise<NextResponse> {
  const actor = await requireRole(["admin", "dispatcher", "accountant"]);
  if (actor instanceof NextResponse) return actor;
  const version = tripRouteExpectedVersion(request);
  if (version == null) {
    return NextResponse.json(
      { error: "A valid Trip version is required.", code: "TRIP_ROUTE_VERSION_REQUIRED" },
      { status: 400 }
    );
  }
  const actorBudgetKey = `${actor.orgId}:${actor.userId}`;
  for (const key of [actor.orgId, actorBudgetKey]) {
    const limited = await checkRateLimit("tripRoute", key, 1);
    if (!limited.ok) return rateLimitedResponse(limited);
  }
  try {
    const { id } = await params;
    const source = await withOrg(
      actor.orgId,
      (tx) => readTripRouteSourceTx(tx, actor.orgId, id, version),
      { isolationLevel: "RepeatableRead" }
    );
    if (!source) {
      return NextResponse.json({ error: "Trip not found" }, { status: 404 });
    }
    const providerRequestCost = options.providerRequestCost(source);
    if (!Number.isSafeInteger(providerRequestCost) || providerRequestCost < 1) {
      throw new Error("Trip route provider cost must be a positive safe integer.");
    }
    const additionalCost = providerRequestCost - 1;
    if (additionalCost > 0) {
      for (const key of [actor.orgId, actorBudgetKey]) {
        const limited = await checkRateLimit("tripRoute", key, additionalCost);
        if (!limited.ok) return rateLimitedResponse(limited);
      }
    }
    const result = await options.calculate(source, request.signal);
    // Mapbox is outside the database transaction. Re-read the complete route
    // substrate afterward: Trip.version alone does not cover load allocation,
    // the org driver-pay setting, or the active immutable pay-policy revision.
    const current = await withOrg(
      actor.orgId,
      (tx) => revalidateTripRouteSourceTx(tx, actor.orgId, id, source),
      { isolationLevel: "RepeatableRead" }
    );
    if (!current) {
      return NextResponse.json({ error: "Trip not found" }, { status: 404 });
    }
    return NextResponse.json(result, {
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch (error) {
    if (error instanceof TripRoutePlanError) return tripRouteErrorResponse(error);
    captureError(error, { scope: options.captureScope });
    return NextResponse.json(
      { error: options.failureMessage },
      { status: 500 }
    );
  }
}
