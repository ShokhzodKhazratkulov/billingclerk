import "server-only";
import { captureError } from "@/lib/observe";
import { canUseGmailConnection } from "@/lib/gmail/access";
import {
  CustomerUpdateAttachmentError,
  loadCustomerUpdateAttachments,
} from "@/lib/gmail/customer-update-attachment";
import type { GmailCustomerUpdateWorkItem } from "@/lib/gmail/customer-update-outbox";
import {
  finishGmailCustomerUpdateCancelled,
  finishGmailCustomerUpdateFailed,
  finishGmailCustomerUpdateSent,
  finishGmailCustomerUpdateUnknown,
  renewGmailCustomerUpdateDeliveryLease,
} from "@/lib/gmail/customer-update-settlement";
import {
  claimGmailSend,
  finishGmailSendAttempt,
  hashGmailSendPayload,
} from "@/lib/gmail/send-attempt";
import {
  isAmbiguousGmailSendFailure,
  sendGmailMessage,
} from "@/lib/gmail/send-message";
import {
  GMAIL_ACCESS_MODES,
  GMAIL_CONNECTION_STATUSES,
} from "@/lib/gmail/types";
import { GmailConnectionError } from "@/lib/gmail/client";
import { withOrg } from "@/lib/with-org";

const AUTOMATION_ROLES = new Set(["owner", "admin", "dispatcher"]);

export type GmailCustomerUpdateDeliveryResult =
  | { status: "sent"; replayed: boolean }
  | { status: "failed"; code: string }
  | { status: "cancelled"; code: string }
  | { status: "unknown"; code: string };

function sendRequestId(deliveryId: string): string {
  return `customer-update:${deliveryId}`;
}

type AutomationEligibility =
  | { ok: true }
  | {
      ok: false;
      code:
        | "automation_authorization_revoked"
        | "load_terminal"
        | "load_temporarily_ineligible";
      disposition: "fail" | "pause" | "cancel";
    };

async function evaluateEligibility(
  work: GmailCustomerUpdateWorkItem
): Promise<AutomationEligibility> {
  return withOrg(work.orgId, async (tx) => {
    const [policy, membership] = await Promise.all([
      tx.gmailCustomerUpdatePolicy.findFirst({
        where: {
          id: work.policyId,
          orgId: work.orgId,
          loadId: work.loadId,
          gmailConnectionId: work.gmailConnectionId,
        },
        include: {
          connection: {
            include: {
              inboxGrants: { select: { role: true, userId: true } },
            },
          },
          load: {
            select: { status: true, delayReason: true },
          },
        },
      }),
      tx.userOrganization.findFirst({
        where: {
          orgId: work.orgId,
          userId: work.authorizedByUserId,
          status: "active",
        },
        select: { role: true },
      }),
    ]);
    if (!policy) {
      return {
        ok: false,
        code: "automation_authorization_revoked",
        disposition: "fail",
      };
    }
    if (
      policy.load.status === "Delivered" ||
      policy.load.status === "Cancelled"
    ) {
      return {
        ok: false,
        code: "load_terminal",
        disposition: "pause",
      };
    }
    const eligibleStatus = policy.inTransitOnly
      ? policy.load.status === "InTransit"
      : policy.load.status === "Pending" ||
        policy.load.status === "InTransit";
    if (
      !eligibleStatus ||
      (policy.suppressWhenDelayed && policy.load.delayReason !== null)
    ) {
      return {
        ok: false,
        code: "load_temporarily_ineligible",
        disposition: "cancel",
      };
    }
    if (
      !policy.enabled ||
      policy.settingsVersion !== work.policySettingsVersion ||
      !membership ||
      !AUTOMATION_ROLES.has(membership.role) ||
      policy.connection.status !== GMAIL_CONNECTION_STATUSES.ACTIVE ||
      (policy.inTransitOnly
        ? policy.load.status !== "InTransit"
        : policy.load.status !== "Pending" &&
          policy.load.status !== "InTransit") ||
      (policy.suppressWhenDelayed && policy.load.delayReason !== null) ||
      !(GMAIL_ACCESS_MODES as readonly string[]).includes(
        policy.connection.accessMode
      )
    ) {
      return {
        ok: false,
        code: "automation_authorization_revoked",
        disposition: "fail",
      };
    }
    const allowed = canUseGmailConnection(
      {
        orgId: work.orgId,
        userId: work.authorizedByUserId,
        email: work.authorizedByEmail,
        role: membership.role,
      },
      {
        ...policy.connection,
        accessMode: policy.connection
          .accessMode as (typeof GMAIL_ACCESS_MODES)[number],
      },
      "send"
    );
    return allowed
      ? { ok: true as const }
      : {
          ok: false as const,
          code: "automation_authorization_revoked" as const,
          disposition: "fail" as const,
        };
  });
}

async function settleEligibilityFailure(args: {
  work: GmailCustomerUpdateWorkItem;
  eligibility: Extract<AutomationEligibility, { ok: false }>;
  payloadHash?: string;
  attemptId?: string;
}): Promise<GmailCustomerUpdateDeliveryResult> {
  if (args.attemptId) {
    await finishGmailSendAttempt({
      orgId: args.work.orgId,
      attemptId: args.attemptId,
      status: "Failed",
    }).catch((error) =>
      captureError(error, {
        scope: "gmail.customer-update.authorization-ledger",
        extra: {
          orgId: args.work.orgId,
          deliveryId: args.work.deliveryId,
        },
      })
    );
  }
  if (args.eligibility.disposition !== "fail") {
    await finishGmailCustomerUpdateCancelled({
      orgId: args.work.orgId,
      deliveryId: args.work.deliveryId,
      attempts: args.work.attempts,
      payloadHash: args.payloadHash,
      code: args.eligibility.code,
      pausePolicy: args.eligibility.disposition === "pause",
    });
    return { status: "cancelled", code: args.eligibility.code };
  }
  await finishGmailCustomerUpdateFailed({
    orgId: args.work.orgId,
    deliveryId: args.work.deliveryId,
    attempts: args.work.attempts,
    payloadHash: args.payloadHash,
    code: args.eligibility.code,
    permanent: true,
  });
  return { status: "failed", code: args.eligibility.code };
}

function permanentGmailFailure(error: unknown): boolean {
  if (!(error instanceof GmailConnectionError)) return false;
  if (
    error.code === "not_configured" ||
    error.code === "not_connected" ||
    error.code === "reauth_required"
  ) {
    return true;
  }
  const status = error.providerHttpStatus;
  return status != null && status >= 400 && status < 500;
}

/**
 * Execute one already-claimed outbox row. Every network operation runs outside
 * the claiming transaction. Authorization is re-read immediately before the
 * irreversible Gmail claim/send boundary.
 */
export async function deliverGmailCustomerUpdate(
  work: GmailCustomerUpdateWorkItem
): Promise<GmailCustomerUpdateDeliveryResult> {
  // Avoid even reading frozen customer documents after the authorizing user,
  // mailbox grant, policy version, or load eligibility has been revoked.
  const initialEligibility = await evaluateEligibility(work);
  if (!initialEligibility.ok) {
    return settleEligibilityFailure({
      work,
      eligibility: initialEligibility,
    });
  }

  let attachments: Awaited<ReturnType<typeof loadCustomerUpdateAttachments>>;
  try {
    attachments = await loadCustomerUpdateAttachments({
      orgId: work.orgId,
      loadId: work.loadId,
      manifest: work.attachmentManifest,
    });
  } catch (error) {
    const attachmentError =
      error instanceof CustomerUpdateAttachmentError
        ? error
        : new CustomerUpdateAttachmentError(
            "attachment_processing_failed",
            false
          );
    await finishGmailCustomerUpdateFailed({
      orgId: work.orgId,
      deliveryId: work.deliveryId,
      attempts: work.attempts,
      code: attachmentError.code,
      permanent: attachmentError.permanent,
    });
    return { status: "failed", code: attachmentError.code };
  }

  const payload = {
    connectionId: work.gmailConnectionId,
    mode: "New" as const,
    to: work.toAddresses,
    cc: work.ccAddresses,
    subject: work.subject,
    body: work.body,
    includeSignature: false,
    attachments,
  };
  const payloadHash = hashGmailSendPayload(payload);
  const expectedLeaseExpiresAt = await renewGmailCustomerUpdateDeliveryLease({
    orgId: work.orgId,
    deliveryId: work.deliveryId,
    attempts: work.attempts,
    expectedLeaseExpiresAt: work.leaseExpiresAt,
  });
  if (!expectedLeaseExpiresAt) {
    return { status: "cancelled", code: "stale_delivery_claim" };
  }
  const claim = await claimGmailSend({
    orgId: work.orgId,
    userId: work.authorizedByUserId,
    connectionId: work.gmailConnectionId,
    requestId: sendRequestId(work.deliveryId),
    payloadHash,
    mode: "New",
  });
  if (claim.kind === "conflict" || claim.kind === "unknown") {
    const code =
      claim.kind === "conflict"
        ? "send_payload_conflict"
        : "send_state_unknown";
    await finishGmailCustomerUpdateUnknown({
      orgId: work.orgId,
      deliveryId: work.deliveryId,
      attempts: work.attempts,
      payloadHash,
      code,
    });
    return { status: "unknown", code };
  }
  if (claim.kind === "sent") {
    await finishGmailCustomerUpdateSent({
      orgId: work.orgId,
      deliveryId: work.deliveryId,
      attempts: work.attempts,
      payloadHash,
      gmailMessageId: claim.gmailMessageId,
      gmailThreadId: claim.gmailThreadId,
    });
    return { status: "sent", replayed: true };
  }

  // The send ledger claim and attachment reads can take time. Re-read every
  // mutable authorization input after the claim, immediately before Gmail.
  // If access changed, close both ledgers as a definite non-send.
  const finalEligibility = await evaluateEligibility(work);
  if (!finalEligibility.ok) {
    return settleEligibilityFailure({
      work,
      eligibility: finalEligibility,
      payloadHash,
      attemptId: claim.attemptId,
    });
  }

  const renewedLease = await renewGmailCustomerUpdateDeliveryLease({
    orgId: work.orgId,
    deliveryId: work.deliveryId,
    attempts: work.attempts,
    expectedLeaseExpiresAt,
  });
  if (!renewedLease) {
    await finishGmailSendAttempt({
      orgId: work.orgId,
      attemptId: claim.attemptId,
      status: "Failed",
    }).catch((error) =>
      captureError(error, {
        scope: "gmail.customer-update.stale-claim-ledger",
        extra: { orgId: work.orgId, deliveryId: work.deliveryId },
      })
    );
    return { status: "cancelled", code: "stale_delivery_claim" };
  }
  let sent: Awaited<ReturnType<typeof sendGmailMessage>>;
  try {
    sent = await sendGmailMessage({
      orgId: work.orgId,
      connectionId: work.gmailConnectionId,
      to: work.toAddresses,
      cc: work.ccAddresses,
      subject: work.subject,
      body: work.body,
      includeSignature: false,
      attachments,
    });
  } catch (error) {
    const ambiguous = isAmbiguousGmailSendFailure(error);
    await finishGmailSendAttempt({
      orgId: work.orgId,
      attemptId: claim.attemptId,
      status: ambiguous ? "Unknown" : "Failed",
    }).catch((ledgerError) =>
      captureError(ledgerError, {
        scope: "gmail.customer-update.send-ledger",
        extra: { orgId: work.orgId, deliveryId: work.deliveryId },
      })
    );
    if (ambiguous) {
      await finishGmailCustomerUpdateUnknown({
        orgId: work.orgId,
        deliveryId: work.deliveryId,
        attempts: work.attempts,
        payloadHash,
        code: "gmail_send_ambiguous",
      });
      return { status: "unknown", code: "gmail_send_ambiguous" };
    }
    await finishGmailCustomerUpdateFailed({
      orgId: work.orgId,
      deliveryId: work.deliveryId,
      attempts: work.attempts,
      payloadHash,
      code:
        error instanceof GmailConnectionError
          ? error.code
          : "gmail_send_failed",
      permanent: permanentGmailFailure(error),
    });
    return {
      status: "failed",
      code:
        error instanceof GmailConnectionError
          ? error.code
          : "gmail_send_failed",
    };
  }

  await finishGmailSendAttempt({
    orgId: work.orgId,
    attemptId: claim.attemptId,
    status: "Sent",
    gmailMessageId: sent.id,
    gmailThreadId: sent.threadId,
  }).catch((error) =>
    captureError(error, {
      scope: "gmail.customer-update.send-ledger",
      extra: { orgId: work.orgId, deliveryId: work.deliveryId },
    })
  );
  await finishGmailCustomerUpdateSent({
    orgId: work.orgId,
    deliveryId: work.deliveryId,
    attempts: work.attempts,
    payloadHash,
    gmailMessageId: sent.id,
    gmailThreadId: sent.threadId,
  });
  return { status: "sent", replayed: false };
}
