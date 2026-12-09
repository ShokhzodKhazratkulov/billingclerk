/**
 * AR unattended-send authorization — GET / PUT / DELETE
 * /api/ar-agent/send-authorization  (R2 fix, §B).
 *
 * This is the last gate before an unattended, irreversible, external capability:
 * enabling this row lets the agent send collections email in the company's name,
 * to payers, without asking again. THIN by design — every decision lives in
 * ar-agent/send-authorization.ts; this route does auth → parse → write → audit.
 *
 * C-18 (the screen must not withhold the deciding fact). The single fact that
 * distinguishes a legitimate grant from a mistaken one is WHICH MAILBOX ADDRESS
 * appears in the From line of every collections email. GET therefore always
 * returns the mailbox and the connection's live status — including when the
 * connection is not Active, where it returns an explicit warning rather than
 * nothing. The grant UI must render that address above its confirm button.
 *
 * requireRole(["owner","admin"]) matches AR_AUTOMATION_ROLES: you may not grant a
 * capability you could not hold yourself.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { clientIp } from "@/lib/client-ip";
import { requireRole } from "@/lib/require-role";
import { withOrg } from "@/lib/with-org";
import { logAction } from "@/lib/audit";
import { captureError } from "@/lib/observe";
import { parseOr400 } from "@/lib/validation";
import { requireGmailConnectionAccess } from "@/lib/gmail/access";
import { GMAIL_CONNECTION_STATUSES } from "@/lib/gmail/types";
import { readArSendAuthorizationTx } from "@/lib/ar-agent/send-authorization";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const putSchema = z
  .object({
    // The mailbox is NAMED explicitly. There is deliberately no "pick the active
    // one" fallback: an unattended send capability must be granted against an
    // address a human read and confirmed, not one the server inferred.
    connectionId: z.string().min(1).max(200),
    // Must be literally true. A grant is never a side effect of a settings save.
    enabled: z.literal(true),
  })
  .strict();

export async function GET() {
  const org = await requireRole(["owner", "admin"]);
  if (org instanceof NextResponse) return org;
  try {
    const view = await withOrg(org.orgId, (tx) =>
      readArSendAuthorizationTx(tx, org.orgId)
    );
    return NextResponse.json({ authorization: view });
  } catch (error) {
    captureError(error, {
      scope: "api.ar-agent.send-authorization.GET",
      extra: { orgId: org.orgId },
    });
    return NextResponse.json(
      { error: "Failed to read the AR send authorization" },
      { status: 500 }
    );
  }
}

export async function PUT(request: NextRequest) {
  const org = await requireRole(["owner", "admin"]);
  if (org instanceof NextResponse) return org;

  const body = parseOr400(putSchema, await request.json().catch(() => ({})));
  if (body instanceof NextResponse) return body;

  try {
    // You may only authorize a mailbox YOU personally may send from. This is the
    // per-inbox grant (Private/Roles/Users/Everyone), evaluated for the CALLER —
    // an admin cannot hand the agent a private mailbox they cannot use.
    const access = await requireGmailConnectionAccess(
      org,
      body.connectionId,
      "send"
    );
    if (!access.ok) {
      return NextResponse.json(
        {
          error:
            access.code === "not_found"
              ? "Gmail connection not found"
              : "You do not have send access to that mailbox",
        },
        { status: access.status }
      );
    }
    if (access.connection.status !== GMAIL_CONNECTION_STATUSES.ACTIVE) {
      return NextResponse.json(
        {
          error: `That mailbox is ${access.connection.status}, not Active — reconnect it before authorizing unattended collections email.`,
          mailbox: access.connection.emailAddress,
        },
        { status: 409 }
      );
    }

    const now = new Date();
    const saved = await withOrg(org.orgId, async (tx) => {
      // @@unique([orgId]) — one authorization per org, so this upsert can never
      // create a second mailbox binding. Re-granting to a DIFFERENT connection
      // re-points the existing row and bumps settingsVersion, which any in-flight
      // send re-asserts against its pinned value before dispatching.
      await tx.arSendAuthorization.upsert({
        where: { orgId: org.orgId },
        create: {
          orgId: org.orgId,
          gmailConnectionId: body.connectionId,
          enabled: true,
          authorizedByUserId: org.userId,
          authorizedByEmail: org.email,
          authorizedByRole: org.role,
          authorizedAt: now,
          consecutiveUnknownSends: 0,
        },
        update: {
          gmailConnectionId: body.connectionId,
          enabled: true,
          authorizedByUserId: org.userId,
          authorizedByEmail: org.email,
          authorizedByRole: org.role,
          authorizedAt: now,
          settingsVersion: { increment: 1 },
          // A fresh grant clears a prior circuit-breaker trip and its attention
          // flag: the human has just looked at this and said yes again.
          consecutiveUnknownSends: 0,
          attentionCode: null,
          attentionAt: null,
          revokedAt: null,
          revokedByUserId: null,
        },
      });
      await logAction(
        org,
        {
          action: "ar_agent.send_authorization_granted",
          entityType: "GmailConnection",
          entityId: body.connectionId,
          changes: {
            after: {
              connectionId: body.connectionId,
              // C-19: a delegated credential gaining unattended WRITE capability
              // must record WHICH credential and WHO granted it, at grant time.
              mailbox: access.connection.emailAddress,
              authorizedByUserId: org.userId,
            },
          },
          route: "PUT /api/ar-agent/send-authorization",
          ip: clientIp(request),
          userAgent: request.headers.get("user-agent") ?? undefined,
        },
        tx
      );
      return readArSendAuthorizationTx(tx, org.orgId);
    });

    return NextResponse.json({ ok: true, authorization: saved });
  } catch (error) {
    captureError(error, {
      scope: "api.ar-agent.send-authorization.PUT",
      extra: { orgId: org.orgId },
    });
    return NextResponse.json(
      { error: "Failed to save the AR send authorization" },
      { status: 500 }
    );
  }
}

export async function DELETE(request: NextRequest) {
  const org = await requireRole(["owner", "admin"]);
  if (org instanceof NextResponse) return org;

  try {
    const now = new Date();
    const result = await withOrg(org.orgId, async (tx) => {
      // Disabled, NEVER deleted: the authorizedBy* snapshot is the audit trail of
      // who granted an unattended external capability, and it must outlive the
      // grant. Revocation is also not retroactive — a message Gmail already
      // accepted stays accepted, and the ledger does not pretend otherwise.
      const changed = await tx.arSendAuthorization.updateMany({
        where: { orgId: org.orgId },
        data: {
          enabled: false,
          revokedAt: now,
          revokedByUserId: org.userId,
          settingsVersion: { increment: 1 },
        },
      });
      if (changed.count === 0) return null;
      await logAction(
        org,
        {
          action: "ar_agent.send_authorization_revoked",
          entityType: "Organization",
          entityId: org.orgId,
          changes: { after: { revokedByUserId: org.userId } },
          route: "DELETE /api/ar-agent/send-authorization",
          ip: clientIp(request),
          userAgent: request.headers.get("user-agent") ?? undefined,
        },
        tx
      );
      return readArSendAuthorizationTx(tx, org.orgId);
    });

    if (!result) {
      return NextResponse.json(
        { error: "No AR send authorization to revoke" },
        { status: 404 }
      );
    }
    return NextResponse.json({ ok: true, authorization: result });
  } catch (error) {
    captureError(error, {
      scope: "api.ar-agent.send-authorization.DELETE",
      extra: { orgId: org.orgId },
    });
    return NextResponse.json(
      { error: "Failed to revoke the AR send authorization" },
      { status: 500 }
    );
  }
}
