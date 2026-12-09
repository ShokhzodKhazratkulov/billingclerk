import "server-only";
import { logAction, type AuditInput } from "@/lib/audit";
import { parseCustomerUpdateAttachmentManifest } from "@/lib/gmail/customer-update-attachment";
import {
  canUseGmailConnection,
  GMAIL_ACCESS_MODES,
} from "@/lib/gmail/access";
import { GMAIL_CONNECTION_STATUSES } from "@/lib/gmail/types";
import type { OrgSession } from "@/lib/require-auth";
import { withOrg } from "@/lib/with-org";

export type CustomerUpdateResolutionResult =
  | { kind: "ok" }
  | {
      kind:
        | "not_found"
        | "conflict"
        | "forbidden"
        | "load_terminal"
        | "load_ineligible"
        | "gmail_connection_unavailable";
    };

export async function resolveGmailCustomerUpdateDelivery(args: {
  actor: OrgSession;
  loadId: string;
  deliveryId: string;
  action: "acknowledge-sent" | "retry-anyway";
  audit?: Pick<AuditInput, "ip" | "userAgent">;
  now?: Date;
}): Promise<CustomerUpdateResolutionResult> {
  const now = args.now ?? new Date();
  return withOrg(args.actor.orgId, async (tx) => {
    const locked = await tx.$queryRaw<
      Array<{
        id: string;
        connectionStatus: string;
        loadStatus: string;
        delayReason: string | null;
      }>
    >`
      SELECT d.id
        , c.status AS "connectionStatus"
        , l.status AS "loadStatus"
        , l."delayReason" AS "delayReason"
      FROM "GmailCustomerUpdateDelivery" d
      JOIN "GmailCustomerUpdatePolicy" p
        ON p.id = d."policyId" AND p."orgId" = d."orgId"
      JOIN "GmailConnection" c
        ON c.id = d."gmailConnectionId" AND c."orgId" = d."orgId"
      JOIN "Load" l
        ON l.id = d."loadId" AND l."orgId" = d."orgId"
      WHERE d.id = ${args.deliveryId}
        AND d."orgId" = ${args.actor.orgId}
        AND d."loadId" = ${args.loadId}
      FOR UPDATE OF d, p, c, l
    `;
    const lockedState = locked[0];
    if (!lockedState) return { kind: "not_found" as const };
    const delivery = await tx.gmailCustomerUpdateDelivery.findFirst({
      where: {
        id: args.deliveryId,
        orgId: args.actor.orgId,
        loadId: args.loadId,
      },
      include: {
        policy: true,
        connection: {
          select: {
            id: true,
            orgId: true,
            emailAddress: true,
            status: true,
            connectedByUserId: true,
            accessMode: true,
            settingsVersion: true,
            signatureHtml: true,
            signatureText: true,
            signatureEnabled: true,
            inboxGrants: { select: { role: true, userId: true } },
          },
        },
      },
    });
    if (
      !delivery ||
      delivery.status !== "Unknown" ||
      delivery.resolution !== null
    ) {
      return { kind: "conflict" as const };
    }
    if (
      !(GMAIL_ACCESS_MODES as readonly string[]).includes(
        delivery.connection.accessMode
      )
    ) {
      return { kind: "forbidden" as const };
    }
    const connection = {
      ...delivery.connection,
      accessMode:
        delivery.connection
          .accessMode as (typeof GMAIL_ACCESS_MODES)[number],
    };
    const mayView = canUseGmailConnection(args.actor, connection, "view");
    const maySend = canUseGmailConnection(args.actor, connection, "send");
    if (!mayView || (args.action === "retry-anyway" && !maySend)) {
      return { kind: "forbidden" as const };
    }
    const terminal =
      lockedState.loadStatus === "Delivered" ||
      lockedState.loadStatus === "Cancelled";
    const eligibleStatus = delivery.policy.inTransitOnly
      ? lockedState.loadStatus === "InTransit"
      : lockedState.loadStatus === "Pending" ||
        lockedState.loadStatus === "InTransit";
    const loadEligible =
      eligibleStatus &&
      (!delivery.policy.suppressWhenDelayed ||
        lockedState.delayReason === null);
    if (args.action === "retry-anyway") {
      if (terminal) return { kind: "load_terminal" as const };
      if (!loadEligible) return { kind: "load_ineligible" as const };
      if (
        lockedState.connectionStatus !==
          GMAIL_CONNECTION_STATUSES.ACTIVE ||
        delivery.gmailConnectionId !==
          delivery.policy.gmailConnectionId
      ) {
        return { kind: "gmail_connection_unavailable" as const };
      }
    }

    const nextRunAt = new Date(
      now.getTime() + delivery.policy.intervalMinutes * 60_000
    );
    const canResume =
      !terminal &&
      loadEligible &&
      maySend &&
      lockedState.connectionStatus === GMAIL_CONNECTION_STATUSES.ACTIVE &&
      delivery.gmailConnectionId === delivery.policy.gmailConnectionId;
    if (args.action === "acknowledge-sent") {
      await tx.gmailCustomerUpdateDelivery.updateMany({
        where: {
          id: delivery.id,
          orgId: args.actor.orgId,
          status: "Unknown",
          resolution: null,
        },
        data: {
          status: "AcknowledgedSent",
          resolution: "AcknowledgedSent",
          resolvedAt: now,
          resolvedByUserId: args.actor.userId,
        },
      });
    } else {
      const retryManifest = parseCustomerUpdateAttachmentManifest(
        delivery.attachmentManifest
      ).map((item) => ({
        documentId: item.documentId,
        sha256: item.sha256,
      }));
      await tx.gmailCustomerUpdateDelivery.updateMany({
        where: {
          id: delivery.id,
          orgId: args.actor.orgId,
          status: "Unknown",
          resolution: null,
        },
        data: {
          resolution: "RetryAuthorized",
          resolvedAt: now,
          resolvedByUserId: args.actor.userId,
        },
      });
      await tx.gmailCustomerUpdateDelivery.create({
        data: {
          orgId: delivery.orgId,
          policyId: delivery.policyId,
          gmailConnectionId: delivery.gmailConnectionId,
          loadId: delivery.loadId,
          // Automatic pauses increment the policy version so any previously
          // claimed work becomes stale. A user-authorized retry is a new row
          // under the current policy version, never a resurrection of that
          // stale authorization snapshot.
          policySettingsVersion: delivery.policy.settingsVersion,
          scheduledFor: now,
          toAddresses: delivery.toAddresses,
          ccAddresses: delivery.ccAddresses,
          subject: delivery.subject,
          body: delivery.body,
          sourceCheckinId: delivery.sourceCheckinId,
          sourceCheckinAt: delivery.sourceCheckinAt,
          attachmentManifest: retryManifest,
          retryOfDeliveryId: delivery.id,
          nextAttemptAt: now,
        },
      });
    }
    await tx.gmailCustomerUpdatePolicy.update({
      where: { id: delivery.policyId },
      data: {
        enabled: canResume,
        nextRunAt: canResume ? nextRunAt : null,
        attentionCode: canResume
          ? null
          : terminal
            ? "load_terminal"
            : lockedState.connectionStatus !==
                GMAIL_CONNECTION_STATUSES.ACTIVE
              ? "gmail_connection_not_active"
              : "automation_authorization_required",
        attentionAt: canResume ? null : now,
        ...(canResume
          ? {
              authorizedByUserId: args.actor.userId,
              authorizedByEmail: args.actor.email,
              authorizedByRole: args.actor.role,
            }
          : {}),
      },
    });
    await logAction(
      args.actor,
      {
        action:
          args.action === "acknowledge-sent"
            ? "gmail.customer_update.unknown_acknowledge"
            : "gmail.customer_update.unknown_retry",
        entityType: "Load",
        entityId: args.loadId,
        route: "POST /api/loads/[id]/customer-updates/resolve",
        ip: args.audit?.ip,
        userAgent: args.audit?.userAgent,
        changes: {
          after: {
            deliveryId: delivery.id,
            resolution:
              args.action === "acknowledge-sent"
                ? "AcknowledgedSent"
                : "RetryAuthorized",
          },
        },
      },
      tx
    );
    return { kind: "ok" as const };
  });
}
