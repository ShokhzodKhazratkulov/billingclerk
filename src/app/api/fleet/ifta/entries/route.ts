import { NextRequest, NextResponse } from "next/server";
import { clientIp } from "@/lib/client-ip";
import { requireRole } from "@/lib/require-role";
import { parseOr400 } from "@/lib/validation";
import { logAction } from "@/lib/audit";
import { withOrg } from "@/lib/with-org";
import { listIftaEntries } from "@/lib/ifta/read";
import { deleteIftaEntry, upsertIftaEntry } from "@/lib/ifta/write";
import { iftaEntryDeleteSchema, iftaEntryUpsertSchema, iftaQuarterQuerySchema } from "@/lib/ifta/validation";
import type { QuarterKey } from "@/lib/ifta/vocabulary";
import { IFTA_READ_ROLES, IFTA_WRITE_ROLES, iftaErrorResponse, iftaJsonBody } from "@/lib/ifta/route-support";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Jurisdiction miles per truck for a quarter (Wave D IFTA worksheet).
 *  GET ?quarter= lists; PUT upserts one (truck, quarter, jurisdiction);
 *  DELETE removes one. Whole miles, entered — never derived. */
export async function GET(request: NextRequest) {
  const org = await requireRole(IFTA_READ_ROLES);
  if (org instanceof NextResponse) return org;
  try {
    const query = parseOr400(iftaQuarterQuerySchema, Object.fromEntries(new URL(request.url).searchParams));
    if (query instanceof NextResponse) return query;
    const items = await withOrg(org.orgId, (tx) => listIftaEntries(tx, org.orgId, query.quarter as QuarterKey));
    return NextResponse.json({ items });
  } catch (error) {
    return iftaErrorResponse(error, "api.fleet.ifta.entries.GET", { orgId: org.orgId });
  }
}

export async function PUT(request: NextRequest) {
  const org = await requireRole(IFTA_WRITE_ROLES);
  if (org instanceof NextResponse) return org;
  try {
    const body = await iftaJsonBody(request);
    if (body instanceof NextResponse) return body;
    const parsed = parseOr400(iftaEntryUpsertSchema, body);
    if (parsed instanceof NextResponse) return parsed;
    const result = await withOrg(org.orgId, async (tx) => {
      const write = await upsertIftaEntry(tx, org.orgId, { email: org.email }, parsed);
      if (!write.ok) return write;
      await logAction(org, { action: "ifta.miles.upsert", entityType: "IftaMileageEntry", entityId: write.entry.id, changes: { before: { totalMiles: write.before }, after: parsed }, route: "PUT /api/fleet/ifta/entries", ip: clientIp(request), userAgent: request.headers.get("user-agent") ?? undefined }, tx);
      return write;
    });
    if (!result.ok) return NextResponse.json({ error: result.refusal.code }, { status: result.refusal.status });
    return NextResponse.json({ entry: result.entry });
  } catch (error) {
    return iftaErrorResponse(error, "api.fleet.ifta.entries.PUT", { orgId: org.orgId });
  }
}

export async function DELETE(request: NextRequest) {
  const org = await requireRole(IFTA_WRITE_ROLES);
  if (org instanceof NextResponse) return org;
  try {
    const body = await iftaJsonBody(request);
    if (body instanceof NextResponse) return body;
    const parsed = parseOr400(iftaEntryDeleteSchema, body);
    if (parsed instanceof NextResponse) return parsed;
    const result = await withOrg(org.orgId, async (tx) => {
      const write = await deleteIftaEntry(tx, org.orgId, parsed.id);
      if (!write.ok) return write;
      await logAction(org, { action: "ifta.miles.delete", entityType: "IftaMileageEntry", entityId: parsed.id, changes: { before: { truckId: write.entry.truckId, quarter: write.entry.quarter, jurisdiction: write.entry.jurisdiction, totalMiles: write.before } }, route: "DELETE /api/fleet/ifta/entries", ip: clientIp(request), userAgent: request.headers.get("user-agent") ?? undefined }, tx);
      return write;
    });
    if (!result.ok) return NextResponse.json({ error: result.refusal.code }, { status: result.refusal.status });
    return NextResponse.json({ ok: true });
  } catch (error) {
    return iftaErrorResponse(error, "api.fleet.ifta.entries.DELETE", { orgId: org.orgId });
  }
}
