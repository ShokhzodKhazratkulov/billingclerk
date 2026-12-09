import { NextRequest, NextResponse } from "next/server";
import { clientIp } from "@/lib/client-ip";
import { requireRole } from "@/lib/require-role";
import { parseOr400 } from "@/lib/validation";
import { logAction } from "@/lib/audit";
import { captureError } from "@/lib/observe";
import { withOrg } from "@/lib/with-org";
import { emailDeliveryReadiness } from "@/lib/email";
import { readRules } from "@/lib/notifications/read";
import { upsertRules } from "@/lib/notifications/write";
import { rulesPatchSchema } from "@/lib/notifications/validation";
import { fleetJsonBody } from "@/lib/fleet/route-support";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ROLES = ["admin"] as const;

/** GET → the effective grid (defaults overlaid by rows) + the email delivery
 *  readiness fact, so the settings page can say WHY email will not go out. */
export async function GET() {
  const org = await requireRole([...ROLES]);
  if (org instanceof NextResponse) return org;
  try {
    const rules = await withOrg(org.orgId, (tx) => readRules(tx, org.orgId));
    return NextResponse.json({ rules, email: emailDeliveryReadiness(org.orgId) });
  } catch (error) {
    captureError(error, { scope: "api.notifications.rules.GET", extra: { orgId: org.orgId } });
    return NextResponse.json({ error: "Request failed" }, { status: 500 });
  }
}

/** PATCH → upsert only the rows the operator changed; returns the fresh grid. */
export async function PATCH(request: NextRequest) {
  const org = await requireRole([...ROLES]);
  if (org instanceof NextResponse) return org;
  try {
    const body = await fleetJsonBody(request);
    if (body instanceof NextResponse) return body;
    const parsed = parseOr400(rulesPatchSchema, body);
    if (parsed instanceof NextResponse) return parsed;
    const rules = await withOrg(org.orgId, async (tx) => {
      await upsertRules(tx, org.orgId, parsed.rules);
      await logAction(org, { action: "settings.notificationRules.update", entityType: "NotificationRule", entityId: org.orgId, changes: { after: parsed.rules }, route: "PATCH /api/notifications/rules", ip: clientIp(request), userAgent: request.headers.get("user-agent") ?? undefined }, tx);
      return readRules(tx, org.orgId);
    });
    return NextResponse.json({ rules, email: emailDeliveryReadiness(org.orgId) });
  } catch (error) {
    captureError(error, { scope: "api.notifications.rules.PATCH", extra: { orgId: org.orgId } });
    return NextResponse.json({ error: "Request failed" }, { status: 500 });
  }
}
