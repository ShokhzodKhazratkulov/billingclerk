/**
 * Disconnect one org-owned Gmail mailbox. Google revocation is best effort;
 * wiping both encrypted local tokens and marking the row Revoked is the
 * load-bearing boundary that immediately stops all local access.
 */
import { NextResponse } from "next/server";
import { requireRole } from "@/lib/require-role";
import {
  GMAIL_CONNECTION_STATUSES,
  GMAIL_MANAGE_ROLES,
} from "@/lib/gmail/types";
import {
  decryptRefreshTokenForRevocation,
  revokeGoogleToken,
} from "@/lib/gmail/client";
import { withOrg } from "@/lib/with-org";
import { logAction } from "@/lib/audit";
import { captureError } from "@/lib/observe";
import { gmailConnectionIdSchema } from "@/lib/gmail/validation";
import { requireGmailConnectionAccess } from "@/lib/gmail/access";
import { pauseCustomerUpdatesForConnectionTx } from "@/lib/gmail/customer-update-policy";
import { pauseArSendAuthorizationForConnectionTx } from "@/lib/ar-agent/send-authorization";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const org = await requireRole([...GMAIL_MANAGE_ROLES]);
  if (org instanceof NextResponse) return org;
  const connectionId = gmailConnectionIdSchema.safeParse((await params).id);
  if (!connectionId.success) {
    return NextResponse.json({ error: "Invalid Gmail connection" }, { status: 400 });
  }
  const id = connectionId.data;
  const access = await requireGmailConnectionAccess(org, id, "manage");
  if (!access.ok) {
    return NextResponse.json(
      { error: access.code === "not_found" ? "Gmail connection not found" : "Forbidden" },
      { status: access.status }
    );
  }

  let refreshToken: string | null = null;
  try {
    refreshToken = await decryptRefreshTokenForRevocation(org.orgId, id);
  } catch (decryptError) {
    // A corrupt/old-key refresh token must never prevent local revocation.
    captureError(decryptError, {
      scope: "api.gmail.connections.decrypt-for-revocation",
      extra: { orgId: org.orgId, connectionId: id },
    });
  }

  try {
    const changed = await withOrg(org.orgId, async (tx) => {
      const result = await tx.gmailConnection.updateMany({
        where: { id, orgId: org.orgId },
        data: {
          status: GMAIL_CONNECTION_STATUSES.REVOKED,
          accessTokenEnc: null,
          refreshTokenEnc: null,
          accessTokenExpiresAt: null,
          historyId: null,
          watchExpiresAt: null,
          lastErrorCode: null,
          lastErrorAt: null,
          tokenVersion: { increment: 1 },
        },
      });
      if (result.count > 0) {
        await pauseCustomerUpdatesForConnectionTx(
          tx,
          org.orgId,
          id
        );
        // Same transaction as the token wipe: an unattended AR collections
        // authorization must not outlive the mailbox it sends from. This is
        // C-18 hygiene — without it the settings screen shows "enabled,
        // healthy" against a dead mailbox until the next send happens to fail.
        // The per-send re-check remains the enforcement boundary (C-2). The row
        // is disabled, never deleted: the authorizedBy* snapshot is the audit
        // trail of who granted the capability.
        await pauseArSendAuthorizationForConnectionTx(
          tx,
          org.orgId,
          id
        );
      }
      return result;
    });

    if (changed.count === 0) {
      return NextResponse.json({ error: "Gmail connection not found" }, { status: 404 });
    }

    // Credential deletion is the security boundary and must not roll back if
    // the follow-up audit sink is unavailable.
    try {
      await withOrg(org.orgId, (tx) =>
        logAction(
          org,
          {
            action: "gmail.disconnect",
            entityType: "GmailConnection",
            entityId: id,
            route: `DELETE /api/gmail/connections/${id}`,
            changes: {
              after: { status: GMAIL_CONNECTION_STATUSES.REVOKED },
            },
          },
          tx
        )
      );
    } catch (auditError) {
      captureError(auditError, {
        scope: "api.gmail.connections.audit",
        extra: { orgId: org.orgId, connectionId: id },
      });
    }

    // Revoke only after the local row is inert; no provider network request may
    // run before the load-bearing local boundary. We intentionally do not call
    // users.stop here because it would require a live access-token transport
    // before the wipe. Any residual push is harmless: the Active-only routing
    // trigger removed this mailbox atomically, and Google token revocation is
    // best effort after local access is already gone.
    if (refreshToken) {
      await revokeGoogleToken(refreshToken).catch((revokeError) =>
        captureError(revokeError, {
          scope: "api.gmail.connections.revoke-google",
          extra: { orgId: org.orgId, connectionId: id },
        })
      );
    }
    return NextResponse.json({ ok: true });
  } catch (error) {
    captureError(error, {
      scope: "api.gmail.connections.DELETE",
      extra: { orgId: org.orgId, connectionId: id },
    });
    return NextResponse.json(
      { error: "Failed to disconnect Gmail" },
      { status: 500 }
    );
  }
}
