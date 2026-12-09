import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/require-role";
import { parseOr400 } from "@/lib/validation";
import { withOrg } from "@/lib/with-org";
import {
  endTripCompensationPolicySchema,
  tripCompensationPolicyQuerySchema,
  tripCompensationPolicyRevisionSchema,
} from "@/lib/trips/compensation-contract";
import { tripCompensationExceptionResponse } from "@/lib/trips/compensation-http";
import {
  endTripCompensationPolicyTx,
  listTripCompensationPoliciesTx,
  reviseTripCompensationPolicyTx,
} from "@/lib/trips/compensation-policy-server";
import { requireTripWritesEnabledTx } from "@/lib/trips/settings";

export async function GET(request: NextRequest) {
  const actor = await requireRole(["admin", "dispatcher", "accountant"]);
  if (actor instanceof NextResponse) return actor;
  const query = parseOr400(
    tripCompensationPolicyQuerySchema,
    Object.fromEntries(new URL(request.url).searchParams.entries())
  );
  if (query instanceof NextResponse) return query;
  try {
    const policies = await withOrg(
      actor.orgId,
      (tx) => listTripCompensationPoliciesTx(tx, actor.orgId, query.driverId),
      { isolationLevel: "RepeatableRead" }
    );
    return NextResponse.json({ policies });
  } catch (error) {
    return tripCompensationExceptionResponse(error, "api.trips.compensation-policies.GET");
  }
}

export async function POST(request: NextRequest) {
  const actor = await requireRole(["admin"]);
  if (actor instanceof NextResponse) return actor;
  const input = parseOr400(
    tripCompensationPolicyRevisionSchema,
    await request.json().catch(() => null)
  );
  if (input instanceof NextResponse) return input;
  try {
    const policy = await withOrg(actor.orgId, async (tx) => {
      await requireTripWritesEnabledTx(tx, actor.orgId);
      return reviseTripCompensationPolicyTx(tx, actor, input);
    });
    return NextResponse.json(policy, { status: 201 });
  } catch (error) {
    return tripCompensationExceptionResponse(error, "api.trips.compensation-policies.POST");
  }
}

export async function DELETE(request: NextRequest) {
  const actor = await requireRole(["admin"]);
  if (actor instanceof NextResponse) return actor;
  const input = parseOr400(
    endTripCompensationPolicySchema,
    await request.json().catch(() => null)
  );
  if (input instanceof NextResponse) return input;
  try {
    const policy = await withOrg(actor.orgId, async (tx) => {
      await requireTripWritesEnabledTx(tx, actor.orgId);
      return endTripCompensationPolicyTx(tx, actor, input);
    });
    return NextResponse.json(policy);
  } catch (error) {
    return tripCompensationExceptionResponse(error, "api.trips.compensation-policies.DELETE");
  }
}
