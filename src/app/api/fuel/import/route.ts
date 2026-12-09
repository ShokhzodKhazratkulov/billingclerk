import { NextRequest, NextResponse } from "next/server";
import { clientIp } from "@/lib/client-ip";
import { requireRole } from "@/lib/require-role";
import { parseOr400 } from "@/lib/validation";
import { logAction } from "@/lib/audit";
import { withOrg } from "@/lib/with-org";
import { FUEL_WRITE_ROLES, fuelErrorResponse, fuelJsonBody } from "@/lib/fuel/route-support";
import { fuelImportSchema } from "@/lib/fuel/validation";
import { importFuel } from "@/lib/fuel/write";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/fuel/import — the rows the browser mapped and previewed
 *  (fuel/csv.ts), re-validated here row by row; units resolved by unit
 *  number, fingerprinted, duplicates skipped, unresolved rows reported. One
 *  transaction: either the whole file's resolvable rows land or none do. */
export async function POST(request: NextRequest) {
  const org = await requireRole(FUEL_WRITE_ROLES);
  if (org instanceof NextResponse) return org;
  try {
    const body = await fuelJsonBody(request);
    if (body instanceof NextResponse) return body;
    const parsed = parseOr400(fuelImportSchema, body);
    if (parsed instanceof NextResponse) return parsed;
    const outcome = await withOrg(org.orgId, async (tx) => {
      const result = await importFuel(tx, org.orgId, { userId: org.userId, email: org.email }, parsed);
      await logAction(
        org,
        {
          action: "fuel.transaction.import",
          entityType: "FuelTransaction",
          changes: { fileName: parsed.fileName, rows: parsed.rows.length, inserted: result.inserted, duplicates: result.duplicates, unresolved: result.unresolved.length },
          route: "POST /api/fuel/import",
          ip: clientIp(request),
          userAgent: request.headers.get("user-agent") ?? undefined,
        },
        tx
      );
      return result;
    }, { timeoutMs: 60_000 });
    return NextResponse.json(outcome, { status: 201 });
  } catch (error) {
    return fuelErrorResponse(error, "api.fuel.import.POST", { orgId: org.orgId });
  }
}
