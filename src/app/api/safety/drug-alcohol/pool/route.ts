import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/require-role";
import { parseOr400 } from "@/lib/validation";
import { logAction } from "@/lib/audit";
import { withOrg } from "@/lib/with-org";
import { listPool } from "@/lib/drug-alcohol/read";
import { enrollDriver } from "@/lib/drug-alcohol/write";
import { daEnrollSchema, daPoolListQuerySchema } from "@/lib/drug-alcohol/validation";
import { DA_ROLES, auditContext, auditRead, daErrorResponse, daJsonBody, refusalResponse } from "@/lib/drug-alcohol/route-support";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Random-pool memberships (SAF-7): GET lists, POST enrolls one driver
 *  (ONE open membership per driver — the partial unique). Admin only. */
export async function GET(request: NextRequest) {
  const org = await requireRole(DA_ROLES);
  if (org instanceof NextResponse) return org;
  try {
    const query = parseOr400(daPoolListQuerySchema, Object.fromEntries(new URL(request.url).searchParams));
    if (query instanceof NextResponse) return query;
    const items = await withOrg(org.orgId, async (tx) => {
      await auditRead(tx, org, request, "pool", { includeRemoved: query.includeRemoved });
      return listPool(tx, org.orgId, query.includeRemoved);
    });
    return NextResponse.json({ items });
  } catch (error) {
    return daErrorResponse(error, "api.safety.drugAlcohol.pool.GET", { orgId: org.orgId });
  }
}

export async function POST(request: NextRequest) {
  const org = await requireRole(DA_ROLES);
  if (org instanceof NextResponse) return org;
  try {
    const body = await daJsonBody(request);
    if (body instanceof NextResponse) return body;
    const parsed = parseOr400(daEnrollSchema, body);
    if (parsed instanceof NextResponse) return parsed;
    const result = await withOrg(org.orgId, async (tx) => {
      const write = await enrollDriver(tx, org.orgId, { email: org.email }, parsed);
      if (!write.ok) return write;
      await logAction(org, { action: "drugAlcohol.pool.enroll", entityType: "DrugAlcoholPoolMembership", entityId: write.membership.id, changes: { after: parsed }, route: "POST /api/safety/drug-alcohol/pool", ...auditContext(request) }, tx);
      return write;
    });
    if (!result.ok) return refusalResponse(result.refusal);
    return NextResponse.json({ membership: result.membership }, { status: 201 });
  } catch (error) {
    return daErrorResponse(error, "api.safety.drugAlcohol.pool.POST", { orgId: org.orgId });
  }
}
