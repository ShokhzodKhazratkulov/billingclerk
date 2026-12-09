/**
 * GET /api/tma/me — the shell header identity for the Mini App (S2).
 *
 * Auth: requireTma. Returns {role, driverName, orgName} — driverName is the linked
 * Driver's name for a driver (null for an owner self-testing), orgName the carrier
 * name. Tenant reads run inside withOrg(ctx.orgId); the Organization row is read by
 * its id within the same scope.
 */
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { requireTma } from "@/lib/require-tma";
import { withOrg } from "@/lib/with-org";
import { captureError } from "@/lib/observe";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const ctx = await requireTma(request);
  if (ctx instanceof NextResponse) return ctx;
  try {
    const me = await withOrg(ctx.orgId, async (tx) => {
      const org = await tx.organization.findFirst({
        where: { id: ctx.orgId },
        select: { name: true },
      });
      let driverName: string | null = null;
      if (ctx.driverId) {
        const driver = await tx.driver.findFirst({
          where: { id: ctx.driverId, orgId: ctx.orgId },
          select: { name: true },
        });
        driverName = driver?.name ?? null;
      }
      return { orgName: org?.name ?? null, driverName };
    });

    return NextResponse.json({ role: ctx.role, driverName: me.driverName, orgName: me.orgName });
  } catch (error) {
    captureError(error, { scope: "api.tma.me.GET", extra: { orgId: ctx.orgId } });
    return NextResponse.json({ error: "Failed to load profile" }, { status: 500 });
  }
}
