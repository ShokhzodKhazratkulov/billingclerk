/**
 * AR-agent org config API — GET/PUT /api/agent-config (Stage 4).
 *
 * The Settings → "AR Collections Agent" card reads/writes this. Thin route over
 * src/lib/ar-agent/config.ts (getArAgentConfig/setArAgentConfig already do the
 * OrgConfig read/write + normalization); this route only gates + parses + audits.
 *
 * owner/admin only — mirrors the other org-policy settings routes
 * (delivery-prefs: requireRole(["owner","admin"])). Flipping the kill switch or
 * autonomy tier is an operational-policy change, not a per-user preference.
 */
import { NextRequest, NextResponse } from "next/server";
import { clientIp } from "@/lib/client-ip";
import { requireRole } from "@/lib/require-role";
import { withOrg } from "@/lib/with-org";
import { logAction } from "@/lib/audit";
import { captureError } from "@/lib/observe";
import { parseOr400, arAgentConfigSchema } from "@/lib/validation";
import { getArAgentConfig, setArAgentConfig } from "@/lib/ar-agent/config";

export async function GET() {
  const org = await requireRole(["owner", "admin"]);
  if (org instanceof NextResponse) return org;

  try {
    const config = await getArAgentConfig(org.orgId);
    return NextResponse.json(config);
  } catch (error) {
    captureError(error, { scope: "api.agent-config.GET", extra: { orgId: org.orgId } });
    return NextResponse.json({ error: "Failed to load collections automation settings" }, { status: 500 });
  }
}

export async function PUT(request: NextRequest) {
  const org = await requireRole(["owner", "admin"]);
  if (org instanceof NextResponse) return org;

  const body = parseOr400(arAgentConfigSchema, await request.json().catch(() => ({})));
  if (body instanceof NextResponse) return body;

  try {
    // setArAgentConfig merges the patch over the current config and normalizes
    // again before persisting (config.ts's own clamp/fallback guards) — this
    // route's zod schema is the clean-400 edge, not the sole guard.
    const config = await setArAgentConfig(org.orgId, body);

    // AuditLog is RLS-governed; scope the write in withOrg like the other
    // settings-write routes (settings/route.ts POST).
    await withOrg(org.orgId, (tx) =>
      logAction(
        org,
        {
          action: "ar_agent.config_updated",
          entityType: "Organization",
          entityId: org.orgId,
          changes: { after: config as unknown as Record<string, unknown> },
          route: "PUT /api/agent-config",
          ip: clientIp(request),
          userAgent: request.headers.get("user-agent") ?? undefined,
        },
        tx
      )
    );

    return NextResponse.json(config);
  } catch (error) {
    captureError(error, { scope: "api.agent-config.PUT", extra: { orgId: org.orgId } });
    return NextResponse.json({ error: "Failed to save collections automation settings" }, { status: 500 });
  }
}
