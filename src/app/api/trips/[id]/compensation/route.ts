import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/require-role";
import { parseOr400 } from "@/lib/validation";
import { withOrg } from "@/lib/with-org";
import {
  tripCompensationConfirmSchema,
  tripCompensationVoidSchema,
} from "@/lib/trips/compensation-contract";
import { tripCompensationExceptionResponse } from "@/lib/trips/compensation-http";
import {
  confirmTripCompensationTx,
  previewTripCompensationTx,
  voidTripCompensationTx,
} from "@/lib/trips/compensation-server";
import { tripWriteResponse } from "@/lib/trips/http";
import {
  requireTripDriverPayEnabled,
  requireTripWritesEnabledTx,
  takeTripFeatureLock,
} from "@/lib/trips/settings";

type Context = { params: Promise<{ id: string }> };

export async function GET(_request: NextRequest, { params }: Context) {
  const actor = await requireRole(["admin", "dispatcher", "accountant"]);
  if (actor instanceof NextResponse) return actor;
  try {
    const { id } = await params;
    const preview = await withOrg(actor.orgId, async (tx) => {
      const settings = await requireTripWritesEnabledTx(tx, actor.orgId);
      requireTripDriverPayEnabled(settings);
      return previewTripCompensationTx(tx, actor.orgId, id);
    });
    return NextResponse.json(preview);
  } catch (error) {
    return tripCompensationExceptionResponse(error, "api.trips.compensation.GET");
  }
}

export async function POST(request: NextRequest, { params }: Context) {
  const actor = await requireRole(["admin", "accountant"]);
  if (actor instanceof NextResponse) return actor;
  const input = parseOr400(
    tripCompensationConfirmSchema,
    await request.json().catch(() => null)
  );
  if (input instanceof NextResponse) return input;
  try {
    const { id } = await params;
    const result = await withOrg(actor.orgId, async (tx) => {
      const settings = await requireTripWritesEnabledTx(tx, actor.orgId);
      requireTripDriverPayEnabled(settings);
      return confirmTripCompensationTx(tx, actor, id, input);
    });
    return tripWriteResponse(result, 201);
  } catch (error) {
    return tripCompensationExceptionResponse(error, "api.trips.compensation.POST");
  }
}

export async function DELETE(request: NextRequest, { params }: Context) {
  const actor = await requireRole(["admin", "accountant"]);
  if (actor instanceof NextResponse) return actor;
  const input = parseOr400(
    tripCompensationVoidSchema,
    await request.json().catch(() => null)
  );
  if (input instanceof NextResponse) return input;
  try {
    const { id } = await params;
    const result = await withOrg(actor.orgId, async (tx) => {
      // Recovery stays possible after either switch is disabled. Sharing the
      // feature lock still makes disable wait for an in-flight void.
      await takeTripFeatureLock(tx, actor.orgId);
      return voidTripCompensationTx(tx, actor, id, input);
    });
    return tripWriteResponse(result);
  } catch (error) {
    return tripCompensationExceptionResponse(error, "api.trips.compensation.DELETE");
  }
}
