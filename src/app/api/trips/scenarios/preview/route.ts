import { NextRequest, NextResponse } from "next/server";
import { captureError } from "@/lib/observe";
import { requireRole } from "@/lib/require-role";
import { parseOr400 } from "@/lib/validation";
import { withOrg } from "@/lib/with-org";
import { tripScenarioPreviewSchema } from "@/lib/trips/scenario-contract";
import { TripScenarioPlanError } from "@/lib/trips/scenario-plan";
import {
  previewTripScenario,
  TripScenarioSourceError,
} from "@/lib/trips/scenario-server";

const PRIVATE_NO_STORE = { "Cache-Control": "private, no-store" } as const;

function scenarioError(error: TripScenarioSourceError | TripScenarioPlanError): NextResponse {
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
    tripScenarioPreviewSchema,
    await request.json().catch(() => null)
  );
  if (input instanceof NextResponse) {
    input.headers.set("Cache-Control", PRIVATE_NO_STORE["Cache-Control"]);
    return input;
  }
  try {
    const preview = await withOrg(
      actor.orgId,
      (tx) => previewTripScenario(tx, actor.orgId, input, { userId: actor.userId }),
      { isolationLevel: "RepeatableRead" }
    );
    return NextResponse.json(preview, { headers: PRIVATE_NO_STORE });
  } catch (error) {
    if (error instanceof TripScenarioSourceError || error instanceof TripScenarioPlanError) {
      return scenarioError(error);
    }
    captureError(error, { scope: "api.trips.scenarios.preview.POST" });
    return NextResponse.json(
      { error: "Failed to preview the Trip scenario" },
      { status: 500, headers: PRIVATE_NO_STORE }
    );
  }
}
