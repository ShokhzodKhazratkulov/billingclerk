import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/require-role";
import { parseOr400 } from "@/lib/validation";
import { logAction } from "@/lib/audit";
import { withOrg } from "@/lib/with-org";
import { listTests } from "@/lib/drug-alcohol/read";
import { createTest } from "@/lib/drug-alcohol/write";
import { daTestCreateSchema, daTestListQuerySchema } from "@/lib/drug-alcohol/validation";
import { DA_ROLES, auditContext, auditRead, daErrorResponse, daJsonBody, refusalResponse } from "@/lib/drug-alcohol/route-support";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The drug & alcohol test register (SAF-7). Admin only, both verbs; every
 *  GET writes an audit row (medical-adjacent PII). `.strict()` bodies. */
export async function GET(request: NextRequest) {
  const org = await requireRole(DA_ROLES);
  if (org instanceof NextResponse) return org;
  try {
    const query = parseOr400(daTestListQuerySchema, Object.fromEntries(new URL(request.url).searchParams));
    if (query instanceof NextResponse) return query;
    const page = await withOrg(org.orgId, async (tx) => {
      await auditRead(tx, org, request, "tests", { filter: query });
      return listTests(tx, org.orgId, query);
    });
    return NextResponse.json(page);
  } catch (error) {
    return daErrorResponse(error, "api.safety.drugAlcohol.tests.GET", { orgId: org.orgId });
  }
}

export async function POST(request: NextRequest) {
  const org = await requireRole(DA_ROLES);
  if (org instanceof NextResponse) return org;
  try {
    const body = await daJsonBody(request);
    if (body instanceof NextResponse) return body;
    const parsed = parseOr400(daTestCreateSchema, body);
    if (parsed instanceof NextResponse) return parsed;
    const result = await withOrg(org.orgId, async (tx) => {
      const write = await createTest(tx, org.orgId, { email: org.email }, parsed);
      if (!write.ok) return write;
      await logAction(org, { action: "drugAlcohol.test.create", entityType: "DrugAlcoholTest", entityId: write.test.id, changes: { after: { driverId: parsed.driverId, testType: parsed.testType, substance: parsed.substance, result: parsed.result, orderedOn: parsed.orderedOn } }, route: "POST /api/safety/drug-alcohol/tests", ...auditContext(request) }, tx);
      return write;
    });
    if (!result.ok) return refusalResponse(result.refusal);
    return NextResponse.json({ test: result.test }, { status: 201 });
  } catch (error) {
    return daErrorResponse(error, "api.safety.drugAlcohol.tests.POST", { orgId: org.orgId });
  }
}
