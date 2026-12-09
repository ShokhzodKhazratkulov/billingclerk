import { NextResponse } from "next/server";
import { logAction } from "@/lib/audit";
import { revokeMcpGrant } from "@/lib/mcp/grants";
import { captureError } from "@/lib/observe";
import { requireSession } from "@/lib/require-auth";
import { withOrg } from "@/lib/with-org";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await requireSession();
  if (session instanceof NextResponse) return session;
  const { id } = await params;
  if (!id || id.length > 200) {
    return NextResponse.json({ error: "Invalid grant." }, { status: 400 });
  }

  try {
    const revoked = await revokeMcpGrant(session.user.id, id);
    if (!revoked) {
      return NextResponse.json({ error: "Connector grant not found." }, { status: 404 });
    }

    try {
      if (revoked.alreadyRevoked) {
        return NextResponse.json({ ok: true });
      }
      await withOrg(revoked.orgId, (tx) =>
        logAction(
          {
            userId: session.user.id,
            email: session.user.email,
            orgId: revoked.orgId,
            role: "self",
          },
          {
            action: "mcp.grant.revoke",
            entityType: "McpGrant",
            entityId: revoked.id,
            route: `DELETE /api/mcp/grants/${revoked.id}`,
            changes: { after: { revokedAt: revoked.revokedAt.toISOString() } },
          },
          tx
        )
      );
    } catch (auditError) {
      // Revocation already committed. Never report a false failure that invites
      // a retry; capture the missing audit as a separate operational defect.
      captureError(auditError, {
        scope: "api.mcp.grants.DELETE.audit",
        extra: { grantId: revoked.id },
      });
    }

    return NextResponse.json({ ok: true });
  } catch (error) {
    captureError(error, { scope: "api.mcp.grants.DELETE", extra: { grantId: id } });
    return NextResponse.json({ error: "Connector could not be revoked." }, { status: 500 });
  }
}
