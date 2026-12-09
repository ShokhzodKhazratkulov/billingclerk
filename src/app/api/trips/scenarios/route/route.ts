import { NextRequest, NextResponse } from "next/server";
import { captureError } from "@/lib/observe";
import { checkRateLimit, rateLimitedResponse } from "@/lib/rate-limit";
import { requireRole } from "@/lib/require-role";
import { parseOr400 } from "@/lib/validation";
import { withOrg } from "@/lib/with-org";
import { tripRouteErrorResponse } from "@/lib/trips/route-api-server";
import { TripRoutePlanError } from "@/lib/trips/route-plan-server";
import { tripScenarioRouteSchema } from "@/lib/trips/scenario-route-contract";
import {
  calculateTripScenarioRoute,
  readTripScenarioRouteSourceTx,
  tripScenarioRouteProviderRequestCost,
} from "@/lib/trips/scenario-route-server";
import { TripScenarioPlanError } from "@/lib/trips/scenario-plan";
import {
  previewTripScenario,
  TripScenarioSourceError,
} from "@/lib/trips/scenario-server";

const PRIVATE_NO_STORE = { "Cache-Control": "private, no-store" } as const;

function privateResponse(response: NextResponse): NextResponse {
  response.headers.set("Cache-Control", PRIVATE_NO_STORE["Cache-Control"]);
  return response;
}

function staleResponse(): NextResponse {
  return NextResponse.json(
    {
      error: "This Trip scenario changed. Refresh the preview before routing it.",
      code: "TRIP_SCENARIO_STALE",
    },
    { status: 409, headers: PRIVATE_NO_STORE }
  );
}

function sourceErrorResponse(
  error: TripScenarioSourceError | TripScenarioPlanError
): NextResponse {
  return NextResponse.json(
    {
      error: error.message,
      code: `TRIP_SCENARIO_${error.code.toUpperCase()}`,
      ...(error instanceof TripScenarioSourceError && error.details !== undefined
        ? { details: error.details }
        : {}),
    },
    { status: 422, headers: PRIVATE_NO_STORE }
  );
}

export async function POST(request: NextRequest) {
  const actor = await requireRole(["admin", "dispatcher"]);
  if (actor instanceof NextResponse) return actor;
  const input = parseOr400(
    tripScenarioRouteSchema,
    await request.json().catch(() => null)
  );
  if (input instanceof NextResponse) return privateResponse(input);

  try {
    const source = await withOrg(
      actor.orgId,
      (tx) => readTripScenarioRouteSourceTx(
        tx,
        actor.orgId,
        actor.userId,
        input.scenario
      ),
      { isolationLevel: "RepeatableRead" }
    );
    if (source.preview.scenarioFingerprint !== input.scenarioFingerprint) {
      return staleResponse();
    }

    const providerCost = tripScenarioRouteProviderRequestCost(source);
    if (providerCost > 0) {
      for (const key of [actor.orgId, `${actor.orgId}:${actor.userId}`]) {
        const limited = await checkRateLimit("tripRoute", key, providerCost);
        if (!limited.ok) return privateResponse(rateLimitedResponse(limited));
      }
    }
    const result = await calculateTripScenarioRoute(
      source,
      fetch,
      request.signal
    );

    if (providerCost > 0) {
      let current;
      try {
        current = await withOrg(
          actor.orgId,
          (tx) => previewTripScenario(tx, actor.orgId, input.scenario, {
            userId: actor.userId,
          }),
          { isolationLevel: "RepeatableRead" }
        );
      } catch (error) {
        if (
          error instanceof TripScenarioSourceError ||
          error instanceof TripScenarioPlanError
        ) {
          return staleResponse();
        }
        throw error;
      }
      if (current.scenarioFingerprint !== input.scenarioFingerprint) {
        return staleResponse();
      }
    }
    return NextResponse.json(result, { headers: PRIVATE_NO_STORE });
  } catch (error) {
    if (error instanceof TripScenarioSourceError || error instanceof TripScenarioPlanError) {
      return sourceErrorResponse(error);
    }
    if (error instanceof TripRoutePlanError) {
      return privateResponse(tripRouteErrorResponse(error));
    }
    captureError(error, { scope: "api.trips.scenarios.route.POST" });
    return NextResponse.json(
      { error: "Failed to calculate the Trip scenario route" },
      { status: 500, headers: PRIVATE_NO_STORE }
    );
  }
}
