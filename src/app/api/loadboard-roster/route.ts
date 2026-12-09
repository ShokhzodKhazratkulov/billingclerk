import { NextRequest, NextResponse } from "next/server";
import { requireOrgSession } from "@/lib/require-auth";
import { requireRole } from "@/lib/require-role";
import { captureError } from "@/lib/observe";
import { loadboardRosterUpdateSchema, parseOr400 } from "@/lib/validation";
import {
  getLoadboardRoster,
  InvalidLoadboardRosterError,
  setLoadboardRoster,
} from "@/lib/loadboard-roster";

export async function GET() {
  const org = await requireOrgSession();
  if (org instanceof NextResponse) return org;
  try {
    return NextResponse.json(await getLoadboardRoster(org.orgId));
  } catch (error) {
    captureError(error, { scope: "api.loadboard-roster.GET", extra: { orgId: org.orgId } });
    return NextResponse.json({ error: "Failed to load board roster" }, { status: 500 });
  }
}

export async function PATCH(request: NextRequest) {
  const org = await requireRole(["owner", "admin", "dispatcher"]);
  if (org instanceof NextResponse) return org;
  const parsed = parseOr400(
    loadboardRosterUpdateSchema,
    await request.json().catch(() => ({}))
  );
  if (parsed instanceof NextResponse) return parsed;
  try {
    return NextResponse.json(await setLoadboardRoster(org, parsed.driverIds));
  } catch (error) {
    if (error instanceof InvalidLoadboardRosterError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    captureError(error, { scope: "api.loadboard-roster.PATCH", extra: { orgId: org.orgId } });
    return NextResponse.json({ error: "Failed to update board roster" }, { status: 500 });
  }
}

