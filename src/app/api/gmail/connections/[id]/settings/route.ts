import { NextRequest, NextResponse } from "next/server";
import { requireOrgSession } from "@/lib/require-auth";
import { gmailConnectionIdSchema } from "@/lib/gmail/validation";
import {
  getGmailConnectionSettings,
  gmailSettingsPatchSchema,
  updateGmailConnectionSettings,
  type GmailSettingsResult,
} from "@/lib/gmail/settings";
import { withOrg } from "@/lib/with-org";
import { logAction } from "@/lib/audit";
import { clientIp } from "@/lib/client-ip";
import { captureError } from "@/lib/observe";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function errorResponse(
  result: Extract<GmailSettingsResult, { ok: false }>
): NextResponse {
  const error =
    result.code === "forbidden"
      ? "Forbidden"
      : result.code === "not_found"
        ? "Gmail connection not found"
        : result.code === "version_conflict"
          ? "Gmail settings changed. Refresh and try again."
          : result.code === "invalid_users"
            ? "Every selected user must be an active office member of this organization"
            : "Email signature is invalid";
  return NextResponse.json(
    {
      error,
      code: result.code,
      ...(result.invalidUserIds
        ? { invalidUserIds: result.invalidUserIds }
        : {}),
    },
    { status: result.status }
  );
}

async function connectionIdFrom(
  params: Promise<{ id: string }>
): Promise<string | null> {
  const parsed = gmailConnectionIdSchema.safeParse((await params).id);
  return parsed.success ? parsed.data : null;
}

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const org = await requireOrgSession();
  if (org instanceof NextResponse) return org;
  const connectionId = await connectionIdFrom(params);
  if (!connectionId) {
    return NextResponse.json(
      { error: "Invalid Gmail connection" },
      { status: 400 }
    );
  }

  try {
    const result = await getGmailConnectionSettings(org, connectionId);
    return result.ok
      ? NextResponse.json(result.settings)
      : errorResponse(result);
  } catch (error) {
    captureError(error, {
      scope: "api.gmail.connection-settings.GET",
      extra: { orgId: org.orgId, connectionId },
    });
    return NextResponse.json(
      { error: "Failed to load Gmail settings" },
      { status: 500 }
    );
  }
}

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const org = await requireOrgSession();
  if (org instanceof NextResponse) return org;
  const connectionId = await connectionIdFrom(params);
  if (!connectionId) {
    return NextResponse.json(
      { error: "Invalid Gmail connection" },
      { status: 400 }
    );
  }
  const parsed = gmailSettingsPatchSchema.safeParse(
    await request.json().catch(() => ({}))
  );
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: parsed.error.issues[0]?.message ?? "Invalid Gmail settings",
        code: "invalid_settings",
      },
      { status: 400 }
    );
  }

  try {
    const result = await updateGmailConnectionSettings(
      org,
      connectionId,
      parsed.data
    );
    if (!result.ok) return errorResponse(result);

    // The settings transaction is authoritative. Audit is a fail-open
    // secondary sink so an observability outage cannot roll back an access
    // restriction or signature change.
    try {
      await withOrg(org.orgId, (tx) =>
        logAction(
          org,
          {
            action: "gmail.settings.update",
            entityType: "GmailConnection",
            entityId: connectionId,
            route: `PATCH /api/gmail/connections/${connectionId}/settings`,
            ip: clientIp(request),
            userAgent: request.headers.get("user-agent") ?? undefined,
            changes: {
              after: {
                accessMode: result.settings.accessMode,
                roleGrantCount: result.settings.roleGrants.length,
                userGrantCount: result.settings.userGrants.length,
                signatureEnabled: result.settings.signatureEnabled,
                signatureOnNew: result.settings.signatureOnNew,
                signatureOnReply: result.settings.signatureOnReply,
                intakeMode: result.settings.intakeMode,
                intakeLabelCount: result.settings.intakeLabelIds.length,
                sendConfirmationMode:
                  result.settings.sendConfirmationMode,
                replyCcMode: result.settings.replyCcMode,
                settingsVersion: result.settings.settingsVersion,
              },
            },
          },
          tx
        )
      );
    } catch (auditError) {
      captureError(auditError, {
        scope: "api.gmail.connection-settings.audit",
        extra: { orgId: org.orgId, connectionId },
      });
    }

    return NextResponse.json(result.settings);
  } catch (error) {
    captureError(error, {
      scope: "api.gmail.connection-settings.PATCH",
      extra: { orgId: org.orgId, connectionId },
    });
    return NextResponse.json(
      { error: "Failed to update Gmail settings" },
      { status: 500 }
    );
  }
}
