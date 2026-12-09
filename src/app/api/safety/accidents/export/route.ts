import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/require-role";
import { parseOr400 } from "@/lib/validation";
import { withOrg } from "@/lib/with-org";
import { buildRegisterCsv, registerRows } from "@/lib/accidents/read";
import { accidentExportQuerySchema } from "@/lib/accidents/validation";
import {
  registerExportFileName,
  resolveRegisterWindow,
} from "@/lib/accidents/register-view";
import {
  ACCIDENT_EXPORT_ROLES,
  accidentErrorResponse,
} from "../route-support";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const org = await requireRole(ACCIDENT_EXPORT_ROLES);
  if (org instanceof NextResponse) return org;
  try {
    const parsed = parseOr400(
      accidentExportQuerySchema,
      Object.fromEntries(new URL(request.url).searchParams)
    );
    if (parsed instanceof NextResponse) return parsed;
    const now = new Date();
    const window = resolveRegisterWindow(now, parsed.from, parsed.to);
    if (!window) {
      return NextResponse.json({ error: "Invalid register window" }, { status: 400 });
    }
    const rows = await withOrg(org.orgId, (tx) =>
      registerRows(tx, org.orgId, window, parsed.recordableOnly)
    );
    return new Response(buildRegisterCsv(rows), {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="${registerExportFileName(now)}"`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    return accidentErrorResponse(error, "api.safety.accidents.export.GET", {
      orgId: org.orgId,
    });
  }
}
