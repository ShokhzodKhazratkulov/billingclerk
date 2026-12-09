import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { z } from "zod";
import { clientIp } from "@/lib/client-ip";
import { mobileCapabilitiesForRole } from "@/lib/mobile/capabilities";
import { requireMobileContext } from "@/lib/mobile/context";
import { captureError } from "@/lib/observe";
import { listOpenPtiDefects, markPtiDefectRepaired } from "@/lib/pti-defects";
import { withOrg } from "@/lib/with-org";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const repairSchema = z.object({
  defectId: z.string().min(1).max(120),
  resolutionNote: z.string().trim().min(3).max(500),
});

export async function GET() {
  const actor = await requireMobileContext();
  if (actor instanceof NextResponse) return actor;
  if (!mobileCapabilitiesForRole(actor.role).includes("pti.defects.manage")) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  try {
    const defects = await withOrg(actor.orgId, (tx) => listOpenPtiDefects(actor, tx));
    return NextResponse.json({ defects: defects ?? [] });
  } catch (error) {
    captureError(error, { scope: "api.mobile.pti.defects.GET", extra: { orgId: actor.orgId } });
    return NextResponse.json({ error: "Failed to load PTI defects" }, { status: 500 });
  }
}

export async function PATCH(request: NextRequest) {
  const actor = await requireMobileContext();
  if (actor instanceof NextResponse) return actor;
  const parsed = repairSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid repair record" },
      { status: 400 }
    );
  }
  try {
    const result = await withOrg(actor.orgId, (tx) =>
      markPtiDefectRepaired(
        actor,
        parsed.data,
        {
          ip: clientIp(request) ?? undefined,
          userAgent: request.headers.get("user-agent") ?? undefined,
        },
        tx
      )
    );
    if (result.ok) return NextResponse.json(result);
    if (result.reason === "forbidden") {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
    if (result.reason === "not_found") {
      return NextResponse.json({ error: "PTI defect not found" }, { status: 404 });
    }
    return NextResponse.json(
      { error: "PTI defect changed. Refresh and try again." },
      { status: 409 }
    );
  } catch (error) {
    captureError(error, {
      scope: "api.mobile.pti.defects.PATCH",
      extra: { orgId: actor.orgId, defectId: parsed.data.defectId },
    });
    return NextResponse.json({ error: "Failed to record PTI repair" }, { status: 500 });
  }
}
