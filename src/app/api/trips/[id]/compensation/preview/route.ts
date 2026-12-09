import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/require-role";
import { parseOr400 } from "@/lib/validation";
import { withOrg } from "@/lib/with-org";
import { tripCompensationPreviewSchema } from "@/lib/trips/compensation-contract";
import { tripCompensationExceptionResponse } from "@/lib/trips/compensation-http";
import { previewTripCompensationTx } from "@/lib/trips/compensation-server";
import {
  requireTripDriverPayEnabled,
  requireTripWritesEnabledTx,
} from "@/lib/trips/settings";

type Context = { params: Promise<{ id: string }> };

export async function POST(request: NextRequest, { params }: Context) {
  const actor = await requireRole(["admin", "dispatcher", "accountant"]);
  if (actor instanceof NextResponse) return actor;
  const input = parseOr400(
    tripCompensationPreviewSchema,
    await request.json().catch(() => null)
  );
  if (input instanceof NextResponse) return input;
  try {
    const { id } = await params;
    const preview = await withOrg(actor.orgId, async (tx) => {
      const settings = await requireTripWritesEnabledTx(tx, actor.orgId);
      requireTripDriverPayEnabled(settings);
      return previewTripCompensationTx(tx, actor.orgId, id, input.manualDriverPayCents);
    });
    return NextResponse.json(preview);
  } catch (error) {
    return tripCompensationExceptionResponse(error, "api.trips.compensation.preview.POST");
  }
}
