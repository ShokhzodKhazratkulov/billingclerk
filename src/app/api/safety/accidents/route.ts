import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/require-role";
import { parseOr400 } from "@/lib/validation";
import { withOrg } from "@/lib/with-org";
import { listAccidents, readAccident } from "@/lib/accidents/read";
import { createAccident } from "@/lib/accidents/write";
import {
  accidentCreateSchema,
  accidentListQuerySchema,
} from "@/lib/accidents/validation";
import { ADJUDICATION_FIELDS } from "@/lib/accidents/vocabulary";
import { refusalResponse } from "@/lib/accidents/refusal";
import {
  ACCIDENT_VIEW_ROLES,
  ACCIDENT_WRITE_ROLES,
  accidentActorFrom,
  accidentErrorResponse,
} from "./route-support";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function canAdjudicate(role: string): boolean {
  return role === "owner" || role === "admin";
}

export async function GET(request: NextRequest) {
  const org = await requireRole(ACCIDENT_VIEW_ROLES);
  if (org instanceof NextResponse) return org;
  try {
    const parsed = parseOr400(
      accidentListQuerySchema,
      Object.fromEntries(new URL(request.url).searchParams)
    );
    if (parsed instanceof NextResponse) return parsed;
    const page = await withOrg(org.orgId, (tx) =>
      listAccidents(tx, org.orgId, parsed)
    );
    return NextResponse.json(page);
  } catch (error) {
    return accidentErrorResponse(error, "api.safety.accidents.GET", {
      orgId: org.orgId,
    });
  }
}

export async function POST(request: NextRequest) {
  const org = await requireRole(ACCIDENT_WRITE_ROLES);
  if (org instanceof NextResponse) return org;
  try {
    const parsed = parseOr400(
      accidentCreateSchema,
      await request.json().catch(() => null)
    );
    if (parsed instanceof NextResponse) return parsed;
    const adjudicationAllowed = canAdjudicate(org.role);
    if (
      !adjudicationAllowed &&
      ADJUDICATION_FIELDS.some((field) => field in parsed)
    ) {
      return NextResponse.json(
        { error: "Forbidden", need: ["admin"], have: org.role },
        { status: 403 }
      );
    }
    const result = await withOrg(org.orgId, async (tx) => {
      const write = await createAccident(
        tx,
        org.orgId,
        parsed,
        accidentActorFrom(org, request, "POST /api/safety/accidents"),
        adjudicationAllowed
      );
      if (!write.ok) return write;
      const accident = await readAccident(tx, org.orgId, write.accident.id);
      if (!accident) throw new Error("created accident projection missing");
      return { ok: true as const, accident };
    });
    if (!result.ok) return refusalResponse(result.refusal);
    return NextResponse.json({ accident: result.accident }, { status: 201 });
  } catch (error) {
    return accidentErrorResponse(error, "api.safety.accidents.POST", {
      orgId: org.orgId,
    });
  }
}
