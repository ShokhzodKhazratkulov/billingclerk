import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/require-role";
import { parseOr400 } from "@/lib/validation";
import { withOrg } from "@/lib/with-org";
import { readAccident } from "@/lib/accidents/read";
import { setAccidentArchived, updateAccident } from "@/lib/accidents/write";
import { accidentPatchSchema } from "@/lib/accidents/validation";
import { ADJUDICATION_FIELDS } from "@/lib/accidents/vocabulary";
import { refusalResponse } from "@/lib/accidents/refusal";
import {
  ACCIDENT_VIEW_ROLES,
  ACCIDENT_WRITE_ROLES,
  accidentActorFrom,
  accidentErrorResponse,
} from "../route-support";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

function canAdjudicate(role: string): boolean {
  return role === "owner" || role === "admin";
}

export async function GET(_request: NextRequest, { params }: Ctx) {
  const org = await requireRole(ACCIDENT_VIEW_ROLES);
  if (org instanceof NextResponse) return org;
  try {
    const { id } = await params;
    const accident = await withOrg(org.orgId, (tx) =>
      readAccident(tx, org.orgId, id)
    );
    if (!accident) {
      return NextResponse.json({ error: "not-found" }, { status: 404 });
    }
    return NextResponse.json({ accident });
  } catch (error) {
    return accidentErrorResponse(error, "api.safety.accidents.id.GET", {
      orgId: org.orgId,
    });
  }
}

export async function PATCH(request: NextRequest, { params }: Ctx) {
  // Resolve the session once before reading the body. The second gate is
  // body-dependent and runs before withOrg (C-2).
  const org = await requireRole(ACCIDENT_WRITE_ROLES);
  if (org instanceof NextResponse) return org;
  try {
    const parsed = parseOr400(
      accidentPatchSchema,
      await request.json().catch(() => null)
    );
    if (parsed instanceof NextResponse) return parsed;
    const adjudicationAllowed = canAdjudicate(org.role);
    const needsAdmin =
      parsed.action !== "update" ||
      ADJUDICATION_FIELDS.some((field) => field in parsed);
    if (needsAdmin && !adjudicationAllowed) {
      return NextResponse.json(
        { error: "Forbidden", need: ["admin"], have: org.role },
        { status: 403 }
      );
    }

    const { id } = await params;
    const actor = accidentActorFrom(
      org,
      request,
      "PATCH /api/safety/accidents/[id]"
    );
    const result = await withOrg(org.orgId, async (tx) => {
      const write =
        parsed.action === "update"
          ? await updateAccident(
              tx,
              org.orgId,
              id,
              parsed.expectedVersion,
              (() => {
                const { action: _action, expectedVersion: _version, ...patch } = parsed;
                void _action;
                void _version;
                return patch;
              })(),
              actor,
              adjudicationAllowed
            )
          : await setAccidentArchived(
              tx,
              org.orgId,
              id,
              parsed.expectedVersion,
              parsed.action === "archive",
              actor
            );
      if (!write.ok) return write;
      const accident = await readAccident(tx, org.orgId, write.accident.id);
      if (!accident) throw new Error("updated accident projection missing");
      return { ok: true as const, accident };
    });
    if (!result.ok) return refusalResponse(result.refusal);
    return NextResponse.json({ accident: result.accident });
  } catch (error) {
    return accidentErrorResponse(error, "api.safety.accidents.id.PATCH", {
      orgId: org.orgId,
    });
  }
}
