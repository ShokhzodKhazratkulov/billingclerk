import { NextRequest, NextResponse } from "next/server";
import { parseOr400 } from "@/lib/validation";
import { requireRole } from "@/lib/require-role";
import { withOrg } from "@/lib/with-org";
import { tripWriteExceptionResponse, tripWriteResponse } from "@/lib/trips/http";
import { tripOpportunityAcceptSchema } from "@/lib/trips/opportunity-accept-contract";
import { acceptTripOpportunity } from "@/lib/trips/opportunity-accept-server";
import { requireTripWritesEnabledTx } from "@/lib/trips/settings";

type Context = { params: Promise<{ id: string }> };

function privateNoStore(response: NextResponse): NextResponse {
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}

export async function POST(request: NextRequest, { params }: Context) {
  const actor = await requireRole(["admin", "dispatcher"]);
  if (actor instanceof NextResponse) return privateNoStore(actor);
  try {
    const input = parseOr400(
      tripOpportunityAcceptSchema,
      await request.json().catch(() => null)
    );
    if (input instanceof NextResponse) return privateNoStore(input);
    const { id } = await params;
    const result = await withOrg(actor.orgId, async (tx) => {
      await requireTripWritesEnabledTx(tx, actor.orgId);
      return acceptTripOpportunity(tx, actor, id, input);
    });
    return privateNoStore(tripWriteResponse(result));
  } catch (error) {
    return privateNoStore(
      tripWriteExceptionResponse(error, "api.trips.opportunities.accept.POST")
    );
  }
}
