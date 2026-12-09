import { NextRequest, NextResponse } from "next/server";
import { requireOrgSession } from "@/lib/require-auth";
import { parseOr400, inspectionsIndexQuerySchema } from "@/lib/validation";
import { listInspections } from "@/lib/inspection-index";
import { captureError } from "@/lib/observe";

export const dynamic = "force-dynamic";

/** GET an org-wide, cursor-paginated inspection index. */
export async function GET(request: NextRequest) {
  const org = await requireOrgSession();
  if (org instanceof NextResponse) return org;

  try {
    const parsed = parseOr400(
      inspectionsIndexQuerySchema,
      Object.fromEntries(new URL(request.url).searchParams)
    );
    if (parsed instanceof NextResponse) return parsed;

    const result = await listInspections(org.orgId, parsed);
    if (result.status === "invalid_cursor") {
      return NextResponse.json({ error: "Invalid cursor" }, { status: 400 });
    }
    return NextResponse.json(result.page);
  } catch (error) {
    captureError(error, {
      scope: "api.inspections.GET",
      extra: { orgId: org.orgId },
    });
    return NextResponse.json(
      { error: "Failed to fetch inspections" },
      { status: 500 }
    );
  }
}
