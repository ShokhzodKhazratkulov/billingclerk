import { NextRequest, NextResponse } from "next/server";
import { clientIp } from "@/lib/client-ip";
import { logActionCritical } from "@/lib/audit-critical";
import { captureError } from "@/lib/observe";
import { requireOrgSession } from "@/lib/require-auth";
import { requireRole } from "@/lib/require-role";
import { parseOr400 } from "@/lib/validation";
import { withOrg } from "@/lib/with-org";
import {
  CREDIT_LIMIT_MODE_KEY,
  parseCreditLimitMode,
} from "@/lib/credit-limit";
import { creditLimitModePatchSchema } from "@/lib/credit-limit-validation";

export async function GET() {
  const actor = await requireOrgSession();
  if (actor instanceof NextResponse) return actor;
  try {
    const mode = await withOrg(actor.orgId, async (tx) => {
      const row = await tx.orgConfig.findUnique({
        where: { orgId_key: { orgId: actor.orgId, key: CREDIT_LIMIT_MODE_KEY } },
        select: { value: true },
      });
      return parseCreditLimitMode(row?.value);
    });
    return NextResponse.json({ mode });
  } catch (error) {
    captureError(error, { scope: "api.settings.credit-limit.GET" });
    return NextResponse.json({ error: "Failed to load credit policy" }, { status: 500 });
  }
}

export async function PATCH(request: NextRequest) {
  const actor = await requireRole(["admin"]);
  if (actor instanceof NextResponse) return actor;
  const patch = parseOr400(
    creditLimitModePatchSchema,
    await request.json().catch(() => null),
  );
  if (patch instanceof NextResponse) return patch;
  try {
    const result = await withOrg(actor.orgId, async (tx) => {
      const previous = await tx.orgConfig.findUnique({
        where: { orgId_key: { orgId: actor.orgId, key: CREDIT_LIMIT_MODE_KEY } },
        select: { value: true },
      });
      await tx.orgConfig.upsert({
        where: { orgId_key: { orgId: actor.orgId, key: CREDIT_LIMIT_MODE_KEY } },
        create: {
          orgId: actor.orgId,
          key: CREDIT_LIMIT_MODE_KEY,
          value: patch.mode,
          isSecret: false,
        },
        update: { value: patch.mode, isSecret: false },
      });
      await logActionCritical(actor, {
        action: "credit_limit.mode.update",
        entityType: "OrgConfig",
        entityId: CREDIT_LIMIT_MODE_KEY,
        changes: {
          before: { mode: parseCreditLimitMode(previous?.value) },
          after: { mode: patch.mode },
        },
        route: "PATCH /api/settings/credit-limit",
        ip: clientIp(request),
        userAgent: request.headers.get("user-agent") ?? undefined,
      }, tx);
      return { mode: patch.mode };
    });
    return NextResponse.json(result);
  } catch (error) {
    captureError(error, { scope: "api.settings.credit-limit.PATCH" });
    return NextResponse.json({ error: "Failed to save credit policy" }, { status: 500 });
  }
}
