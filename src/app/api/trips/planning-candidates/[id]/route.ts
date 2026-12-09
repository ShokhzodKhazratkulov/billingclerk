import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/require-role";
import { parseOr400 } from "@/lib/validation";
import { withOrg } from "@/lib/with-org";
import { tripPlanningCandidateMutationSchema } from "@/lib/trips/planning-candidate-contract";
import {
  privateTripPlanningResponse,
  tripPlanningCandidateExceptionResponse,
  tripPlanningCandidateWriteResponse,
} from "@/lib/trips/planning-candidate-http";
import { mutateTripPlanningCandidate } from "@/lib/trips/planning-candidate-server";
import { requireTripWritesEnabledTx } from "@/lib/trips/settings";

type Context = { params: Promise<{ id: string }> };

export async function PATCH(request: NextRequest, { params }: Context) {
  const actor = await requireRole(["admin", "dispatcher"]);
  if (actor instanceof NextResponse) return privateTripPlanningResponse(actor);
  const input = parseOr400(
    tripPlanningCandidateMutationSchema,
    await request.json().catch(() => null)
  );
  if (input instanceof NextResponse) return privateTripPlanningResponse(input);
  const { id } = await params;
  try {
    const result = await withOrg(actor.orgId, async (tx) => {
      await requireTripWritesEnabledTx(tx, actor.orgId);
      return mutateTripPlanningCandidate(tx, actor, id, input);
    });
    return tripPlanningCandidateWriteResponse(result);
  } catch (error) {
    return tripPlanningCandidateExceptionResponse(error, "api.trips.planning-candidates.PATCH");
  }
}
