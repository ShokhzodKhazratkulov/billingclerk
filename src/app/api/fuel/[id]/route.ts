import { NextRequest, NextResponse } from "next/server";
import { clientIp } from "@/lib/client-ip";
import { requireRole } from "@/lib/require-role";
import { parseOr400 } from "@/lib/validation";
import { logAction } from "@/lib/audit";
import { withOrg } from "@/lib/with-org";
import { readFuel } from "@/lib/fuel/read";
import { FUEL_READ_ROLES, FUEL_VOID_ROLES, FUEL_WRITE_ROLES, fuelErrorResponse, fuelJsonBody, refusalResponse } from "@/lib/fuel/route-support";
import { fuelUpdateSchema } from "@/lib/fuel/validation";
import { updateFuel, voidFuel } from "@/lib/fuel/write";
import { z } from "zod";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };
const voidSchema = z.object({ reason: z.string().trim().max(500).nullable().optional() }).strict();

export async function GET(_request: NextRequest, { params }: Ctx) {
  const org = await requireRole(FUEL_READ_ROLES);
  if (org instanceof NextResponse) return org;
  try {
    const { id } = await params;
    const row = await withOrg(org.orgId, (tx) => readFuel(tx, org.orgId, id));
    if (!row) return NextResponse.json({ error: "not-found" }, { status: 404 });
    return NextResponse.json({ row });
  } catch (error) {
    return fuelErrorResponse(error, "api.fuel.id.GET", { orgId: org.orgId });
  }
}

export async function PATCH(request: NextRequest, { params }: Ctx) {
  const org = await requireRole(FUEL_WRITE_ROLES);
  if (org instanceof NextResponse) return org;
  try {
    const { id } = await params;
    const body = await fuelJsonBody(request);
    if (body instanceof NextResponse) return body;
    const parsed = parseOr400(fuelUpdateSchema, body);
    if (parsed instanceof NextResponse) return parsed;
    const result = await withOrg(org.orgId, async (tx) => {
      const write = await updateFuel(tx, org.orgId, id, parsed);
      if (!write.ok) return write;
      await logAction(
        org,
        {
          action: "fuel.transaction.update",
          entityType: "FuelTransaction",
          entityId: id,
          changes: { before: write.before, after: parsed },
          route: "PATCH /api/fuel/[id]",
          ip: clientIp(request),
          userAgent: request.headers.get("user-agent") ?? undefined,
        },
        tx
      );
      return write;
    });
    if (!result.ok) return refusalResponse(result.refusal);
    return NextResponse.json({ row: result.row });
  } catch (error) {
    return fuelErrorResponse(error, "api.fuel.id.PATCH", { orgId: org.orgId });
  }
}

/** DELETE /api/fuel/[id] — VOID (the tombstone), never a row delete: the
 *  purchase stays as history and out of every roll-up. Admin/accountant. */
export async function DELETE(request: NextRequest, { params }: Ctx) {
  const org = await requireRole(FUEL_VOID_ROLES);
  if (org instanceof NextResponse) return org;
  try {
    const { id } = await params;
    const text = await request.text();
    const parsed = parseOr400(voidSchema, text.trim() === "" ? {} : JSON.parse(text));
    if (parsed instanceof NextResponse) return parsed;
    const result = await withOrg(org.orgId, async (tx) => {
      const write = await voidFuel(tx, org.orgId, id, parsed.reason ?? null);
      if (!write.ok) return write;
      await logAction(
        org,
        {
          action: "fuel.transaction.void",
          entityType: "FuelTransaction",
          entityId: id,
          changes: { before: write.before, after: { voidedAt: write.row.voidedAt, voidReason: write.row.voidReason } },
          route: "DELETE /api/fuel/[id]",
          ip: clientIp(request),
          userAgent: request.headers.get("user-agent") ?? undefined,
        },
        tx
      );
      return write;
    });
    if (!result.ok) return refusalResponse(result.refusal);
    return NextResponse.json({ row: result.row });
  } catch (error) {
    return fuelErrorResponse(error, "api.fuel.id.DELETE", { orgId: org.orgId });
  }
}
