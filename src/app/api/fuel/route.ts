import { NextRequest, NextResponse } from "next/server";
import { clientIp } from "@/lib/client-ip";
import { requireRole } from "@/lib/require-role";
import { parseOr400 } from "@/lib/validation";
import { logAction } from "@/lib/audit";
import { withOrg } from "@/lib/with-org";
import { listFuel } from "@/lib/fuel/read";
import { FUEL_READ_ROLES, FUEL_WRITE_ROLES, fuelErrorResponse, fuelJsonBody, refusalResponse } from "@/lib/fuel/route-support";
import { fuelCreateSchema, fuelListQuerySchema } from "@/lib/fuel/validation";
import { createFuel } from "@/lib/fuel/write";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/fuel — the fuel ledger (cursor-paginated, newest first). */
export async function GET(request: NextRequest) {
  const org = await requireRole(FUEL_READ_ROLES);
  if (org instanceof NextResponse) return org;
  try {
    const query = parseOr400(fuelListQuerySchema, Object.fromEntries(new URL(request.url).searchParams));
    if (query instanceof NextResponse) return query;
    const page = await withOrg(org.orgId, (tx) => listFuel(tx, org.orgId, query));
    return NextResponse.json(page);
  } catch (error) {
    return fuelErrorResponse(error, "api.fuel.GET", { orgId: org.orgId });
  }
}

/** POST /api/fuel — one purchase by hand. Integer thousandths + integer cents
 *  on the wire (C-5); source/fingerprint/void are unknown keys (C-2). */
export async function POST(request: NextRequest) {
  const org = await requireRole(FUEL_WRITE_ROLES);
  if (org instanceof NextResponse) return org;
  try {
    const body = await fuelJsonBody(request);
    if (body instanceof NextResponse) return body;
    const parsed = parseOr400(fuelCreateSchema, body);
    if (parsed instanceof NextResponse) return parsed;
    const result = await withOrg(org.orgId, async (tx) => {
      const write = await createFuel(tx, org.orgId, { userId: org.userId, email: org.email }, parsed);
      if (!write.ok) return write;
      await logAction(
        org,
        {
          action: "fuel.transaction.create",
          entityType: "FuelTransaction",
          entityId: write.row.id,
          changes: { after: { truckId: parsed.truckId, purchasedOn: parsed.purchasedOn, gallonsThousandths: parsed.gallonsThousandths, totalCents: parsed.totalCents, jurisdiction: parsed.jurisdiction, chargeback: parsed.chargeback } },
          route: "POST /api/fuel",
          ip: clientIp(request),
          userAgent: request.headers.get("user-agent") ?? undefined,
        },
        tx
      );
      return write;
    });
    if (!result.ok) return refusalResponse(result.refusal);
    return NextResponse.json({ row: result.row }, { status: 201 });
  } catch (error) {
    return fuelErrorResponse(error, "api.fuel.POST", { orgId: org.orgId });
  }
}
