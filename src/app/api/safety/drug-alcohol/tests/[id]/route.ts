import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/require-role";
import { parseOr400 } from "@/lib/validation";
import { logAction } from "@/lib/audit";
import { withOrg } from "@/lib/with-org";
import { readTest } from "@/lib/drug-alcohol/read";
import { updateTest, voidTest } from "@/lib/drug-alcohol/write";
import { daTestUpdateSchema, daVoidSchema } from "@/lib/drug-alcohol/validation";
import { DA_ROLES, auditContext, auditRead, daErrorResponse, daJsonBody, refusalResponse } from "@/lib/drug-alcohol/route-support";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(request: NextRequest, { params }: Ctx) {
  const org = await requireRole(DA_ROLES);
  if (org instanceof NextResponse) return org;
  try {
    const { id } = await params;
    const row = await withOrg(org.orgId, async (tx) => {
      await auditRead(tx, org, request, "test", { testId: id });
      return readTest(tx, org.orgId, id);
    });
    if (!row) return NextResponse.json({ error: "not-found" }, { status: 404 });
    return NextResponse.json({ test: row });
  } catch (error) {
    return daErrorResponse(error, "api.safety.drugAlcohol.test.GET", { orgId: org.orgId });
  }
}

export async function PATCH(request: NextRequest, { params }: Ctx) {
  const org = await requireRole(DA_ROLES);
  if (org instanceof NextResponse) return org;
  try {
    const { id } = await params;
    const body = await daJsonBody(request);
    if (body instanceof NextResponse) return body;
    const parsed = parseOr400(daTestUpdateSchema, body);
    if (parsed instanceof NextResponse) return parsed;
    const result = await withOrg(org.orgId, async (tx) => {
      const write = await updateTest(tx, org.orgId, id, parsed);
      if (!write.ok) return write;
      await logAction(org, { action: "drugAlcohol.test.update", entityType: "DrugAlcoholTest", entityId: id, changes: { before: write.before, after: parsed }, route: "PATCH /api/safety/drug-alcohol/tests/[id]", ...auditContext(request) }, tx);
      return write;
    });
    if (!result.ok) return refusalResponse(result.refusal);
    return NextResponse.json({ test: result.test });
  } catch (error) {
    return daErrorResponse(error, "api.safety.drugAlcohol.test.PATCH", { orgId: org.orgId });
  }
}

/** DELETE = VOID (tombstone with a reason); a test row is never deleted. */
export async function DELETE(request: NextRequest, { params }: Ctx) {
  const org = await requireRole(DA_ROLES);
  if (org instanceof NextResponse) return org;
  try {
    const { id } = await params;
    const body = await daJsonBody(request);
    if (body instanceof NextResponse) return body;
    const parsed = parseOr400(daVoidSchema, body);
    if (parsed instanceof NextResponse) return parsed;
    const result = await withOrg(org.orgId, async (tx) => {
      const write = await voidTest(tx, org.orgId, id, parsed.reason);
      if (!write.ok) return write;
      await logAction(org, { action: "drugAlcohol.test.void", entityType: "DrugAlcoholTest", entityId: id, changes: { before: write.before, after: { voidReason: parsed.reason } }, route: "DELETE /api/safety/drug-alcohol/tests/[id]", ...auditContext(request) }, tx);
      return write;
    });
    if (!result.ok) return refusalResponse(result.refusal);
    return NextResponse.json({ test: result.test });
  } catch (error) {
    return daErrorResponse(error, "api.safety.drugAlcohol.test.DELETE", { orgId: org.orgId });
  }
}
