import { NextRequest, NextResponse } from "next/server";
import { requireOrgSession } from "@/lib/require-auth";
import { requireRole } from "@/lib/require-role";
import { captureError } from "@/lib/observe";
import { parseOr400, automationPrefUpdateSchema } from "@/lib/validation";
import { getAutomationPrefs, setAutomation } from "@/lib/automation-prefs";
import { withOrg } from "@/lib/with-org";
import { logAction } from "@/lib/audit";

export async function GET() {
  const org = await requireOrgSession();
  if (org instanceof NextResponse) return org;
  try {
    return NextResponse.json(await getAutomationPrefs(org.orgId));
  } catch (error) {
    captureError(error, { scope: "api.settings.automations.GET", extra: { orgId: org.orgId } });
    return NextResponse.json({ error: "Failed to load automation preferences" }, { status: 500 });
  }
}

export async function PATCH(request: NextRequest) {
  const org = await requireRole(["owner", "admin"]);
  if (org instanceof NextResponse) return org;
  const parsed = parseOr400(
    automationPrefUpdateSchema,
    await request.json().catch(() => ({}))
  );
  if (parsed instanceof NextResponse) return parsed;
  try {
    const prefs = await withOrg(org.orgId, async (tx) => {
      await setAutomation(org.orgId, parsed.key, parsed.enabled, tx);
      await logAction(org, {
        action: "settings.automation.update",
        entityType: "AppConfig",
        changes: { key: parsed.key, enabled: parsed.enabled },
        route: "PATCH /api/settings/automations",
      }, tx);
      return getAutomationPrefs(org.orgId, tx);
    });
    return NextResponse.json(prefs);
  } catch (error) {
    captureError(error, {
      scope: "api.settings.automations.PATCH",
      extra: { orgId: org.orgId, key: parsed.key },
    });
    return NextResponse.json({ error: "Failed to update automation preferences" }, { status: 500 });
  }
}
