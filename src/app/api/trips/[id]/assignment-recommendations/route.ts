import { NextRequest, NextResponse } from "next/server";
import { captureError } from "@/lib/observe";
import { requireRole } from "@/lib/require-role";
import { withOrg } from "@/lib/with-org";
import {
  readTripAssignmentRecommendationsTx,
  TripAssignmentRecommendationError,
} from "@/lib/trips/assignment-recommendation-server";

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const actor = await requireRole(["admin", "dispatcher"]);
  if (actor instanceof NextResponse) return actor;
  const rawVersion = request.nextUrl.searchParams.get("version");
  if (!rawVersion || !/^\d+$/.test(rawVersion)) {
    return NextResponse.json({ error: "A valid Trip version is required." }, { status: 400 });
  }
  const version = Number(rawVersion);
  if (!Number.isSafeInteger(version)) {
    return NextResponse.json({ error: "A valid Trip version is required." }, { status: 400 });
  }
  try {
    const { id } = await params;
    const result = await withOrg(
      actor.orgId,
      (tx) => readTripAssignmentRecommendationsTx(tx, actor.orgId, id, version),
      { isolationLevel: "RepeatableRead" }
    );
    return NextResponse.json(result, {
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch (error) {
    if (error instanceof TripAssignmentRecommendationError) {
      const status = error.code === "not_found" ? 404 : 409;
      return NextResponse.json(
        { error: error.message, code: `TRIP_ASSIGNMENT_${error.code.toUpperCase()}` },
        { status, headers: { "Cache-Control": "private, no-store" } }
      );
    }
    captureError(error, { scope: "api.trips.assignment-recommendations.GET" });
    return NextResponse.json({ error: "Failed to load assignment recommendations." }, { status: 500 });
  }
}
