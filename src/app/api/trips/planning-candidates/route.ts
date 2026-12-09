import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/require-role";
import { parseOr400 } from "@/lib/validation";
import { withOrg } from "@/lib/with-org";
import {
  tripPlanningCandidateCreateSchema,
  tripPlanningCandidateListSchema,
} from "@/lib/trips/planning-candidate-contract";
import {
  privateTripPlanningResponse,
  tripPlanningCandidateExceptionResponse,
  tripPlanningCandidateWriteResponse,
} from "@/lib/trips/planning-candidate-http";
import { listTripPlanningCandidates } from "@/lib/trips/planning-candidate-read";
import { createTripPlanningCandidate } from "@/lib/trips/planning-candidate-server";
import { requireTripWritesEnabledTx } from "@/lib/trips/settings";

const PRIVATE_HEADERS = { "Cache-Control": "private, no-store" } as const;

export async function GET(request: NextRequest) {
  const actor = await requireRole(["admin", "dispatcher"]);
  if (actor instanceof NextResponse) return privateTripPlanningResponse(actor);
  const input = parseOr400(
    tripPlanningCandidateListSchema,
    Object.fromEntries(new URL(request.url).searchParams.entries())
  );
  if (input instanceof NextResponse) return privateTripPlanningResponse(input);
  try {
    const result = await withOrg(actor.orgId, (tx) =>
      listTripPlanningCandidates(tx, actor, input)
    );
    if ("ok" in result && result.ok === false) {
      return NextResponse.json(
        { error: result.message, code: result.code },
        { status: 400, headers: PRIVATE_HEADERS }
      );
    }
    return NextResponse.json(result, { headers: PRIVATE_HEADERS });
  } catch (error) {
    return tripPlanningCandidateExceptionResponse(error, "api.trips.planning-candidates.GET");
  }
}

export async function POST(request: NextRequest) {
  const actor = await requireRole(["admin", "dispatcher"]);
  if (actor instanceof NextResponse) return privateTripPlanningResponse(actor);
  const input = parseOr400(
    tripPlanningCandidateCreateSchema,
    await request.json().catch(() => null)
  );
  if (input instanceof NextResponse) return privateTripPlanningResponse(input);
  try {
    const result = await withOrg(actor.orgId, async (tx) => {
      await requireTripWritesEnabledTx(tx, actor.orgId);
      return createTripPlanningCandidate(tx, actor, input);
    });
    return tripPlanningCandidateWriteResponse(result, 201);
  } catch (error) {
    return tripPlanningCandidateExceptionResponse(error, "api.trips.planning-candidates.POST");
  }
}
