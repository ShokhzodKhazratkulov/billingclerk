/**
 * GET /api/mobile/v1/pti/today — today's PreTrip/PostTrip completion status,
 * the driver's streak, and the active checklist template for their equipment
 * type (full sections included so the native client can render offline).
 */
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { mobileCapabilitiesForRole } from "@/lib/mobile/capabilities";
import { requireMobileContext } from "@/lib/mobile/context";
import { captureError } from "@/lib/observe";
import { isUniqueViolation } from "@/lib/prisma-errors";
import { getPtiToday, type PtiTodayResult } from "@/lib/pti-queries";
import { ptiTimeZoneSchema } from "@/lib/pti-validation";
import { withOrg } from "@/lib/with-org";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const actor = await requireMobileContext();
  if (actor instanceof NextResponse) return actor;
  if (!mobileCapabilitiesForRole(actor.role).includes("pti.submit")) {
    return NextResponse.json({ error: "You do not have access to PTI." }, { status: 403 });
  }

  const timeZone = ptiTimeZoneSchema.safeParse(new URL(request.url).searchParams.get("timeZone"));
  if (!timeZone.success) {
    return NextResponse.json(
      { error: timeZone.error.issues[0]?.message ?? "A valid time zone is required." },
      { status: 400 }
    );
  }

  const run = () =>
    withOrg(actor.orgId, (tx) => getPtiToday(actor, { timeZone: timeZone.data }, tx));

  try {
    let result: PtiTodayResult;
    try {
      result = await run();
    } catch (error) {
      // A concurrent first-use lost the template-seed race
      // (getOrCreateActiveInspection precedent, src/lib/inspection.ts) — the
      // whole withOrg tx aborted; retry once against a fresh tx, which will
      // now find the winner's row.
      if (!isUniqueViolation(error)) throw error;
      result = await run();
    }
    if (!result.ok) {
      return NextResponse.json(
        { error: "Your driver profile is not linked to this account." },
        { status: 403 }
      );
    }
    return NextResponse.json(result);
  } catch (error) {
    captureError(error, { scope: "api.mobile.pti.today.GET", extra: { orgId: actor.orgId } });
    return NextResponse.json({ error: "Failed to load PTI status" }, { status: 500 });
  }
}
