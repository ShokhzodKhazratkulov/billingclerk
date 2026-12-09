import { NextRequest, NextResponse } from "next/server";
import { MoneyError } from "@/lib/money";
import { captureError } from "@/lib/observe";
import { requireRole } from "@/lib/require-role";
import { parseOr400 } from "@/lib/validation";
import { withOrg } from "@/lib/with-org";
import { TripAnalyticsDataError } from "@/lib/trips/analytics";
import {
  readTripAnalyticsTx,
  TripAnalyticsScopeError,
} from "@/lib/trips/analytics-read";
import { tripListQuerySchema } from "@/lib/trips/contract";

export async function GET(request: NextRequest) {
  const actor = await requireRole(["admin", "dispatcher", "accountant"]);
  if (actor instanceof NextResponse) return actor;
  const filters = parseOr400(
    tripListQuerySchema,
    Object.fromEntries(new URL(request.url).searchParams.entries())
  );
  if (filters instanceof NextResponse) return filters;

  try {
    const summary = await withOrg(actor.orgId, (tx) =>
      readTripAnalyticsTx(tx, actor.orgId, filters)
    );
    return NextResponse.json(summary);
  } catch (error) {
    if (error instanceof TripAnalyticsScopeError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    captureError(error, { scope: "api.trips.analytics.GET" });
    if (error instanceof MoneyError || error instanceof TripAnalyticsDataError) {
      return NextResponse.json(
        { error: "Trip analytics is unavailable because its source data needs review." },
        { status: 409 }
      );
    }
    return NextResponse.json({ error: "Failed to fetch Trip analytics" }, { status: 500 });
  }
}
