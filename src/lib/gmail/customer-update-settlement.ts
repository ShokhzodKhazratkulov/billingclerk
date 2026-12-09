import "server-only";
import { logAction, systemActor } from "@/lib/audit";
import {
  GMAIL_CUSTOMER_UPDATE_DELIVERY_LEASE_MS,
  GMAIL_CUSTOMER_UPDATE_MAX_SEND_ATTEMPTS,
  GMAIL_CUSTOMER_UPDATE_RETRY_BACKOFF_MS,
} from "@/lib/gmail/customer-update-runtime";
import { withOrg } from "@/lib/with-org";

export async function renewGmailCustomerUpdateDeliveryLease(args: {
  orgId: string;
  deliveryId: string;
  attempts: number;
  expectedLeaseExpiresAt: Date;
  now?: Date;
}): Promise<Date | null> {
  const now = args.now ?? new Date();
  const leaseExpiresAt = new Date(
    Math.max(
      now.getTime() + GMAIL_CUSTOMER_UPDATE_DELIVERY_LEASE_MS,
      args.expectedLeaseExpiresAt.getTime() + 1
    )
  );
  const updated = await withOrg(args.orgId, (tx) =>
    tx.gmailCustomerUpdateDelivery.updateMany({
      where: {
        id: args.deliveryId,
        orgId: args.orgId,
        status: "Processing",
        attempts: args.attempts,
        leaseExpiresAt: {
          equals: args.expectedLeaseExpiresAt,
          gt: now,
        },
      },
      data: { leaseExpiresAt },
    })
  );
  return updated.count === 1 ? leaseExpiresAt : null;
}

export async function finishGmailCustomerUpdateSent(args: {
  orgId: string;
  deliveryId: string;
  attempts: number;
  payloadHash: string;
  gmailMessageId: string;
  gmailThreadId: string;
  now?: Date;
}): Promise<boolean> {
  const now = args.now ?? new Date();
  return withOrg(args.orgId, async (tx) => {
    const updated = await tx.gmailCustomerUpdateDelivery.updateMany({
      where: {
        id: args.deliveryId,
        orgId: args.orgId,
        attempts: args.attempts,
        OR: [
          { status: "Processing" },
          { status: "Unknown", resolution: null },
        ],
      },
      data: {
        status: "Sent",
        payloadHash: args.payloadHash,
        gmailMessageId: args.gmailMessageId,
        gmailThreadId: args.gmailThreadId,
        sentAt: now,
        nextAttemptAt: null,
        leaseExpiresAt: null,
        lastErrorCode: null,
      },
    });
    if (updated.count === 1) {
      await logAction(
        systemActor(args.orgId, "gmail-customer-update"),
        {
          action: "gmail.customer_update.sent",
          entityType: "GmailCustomerUpdateDelivery",
          entityId: args.deliveryId,
          route: "cron:gmail-customer-updates",
          changes: { after: { gmailThreadId: args.gmailThreadId } },
        },
        tx
      );
    }
    return updated.count === 1;
  });
}

export async function finishGmailCustomerUpdateCancelled(args: {
  orgId: string;
  deliveryId: string;
  attempts: number;
  code: string;
  pausePolicy: boolean;
  payloadHash?: string;
  now?: Date;
}): Promise<void> {
  const now = args.now ?? new Date();
  await withOrg(args.orgId, async (tx) => {
    const delivery = await tx.gmailCustomerUpdateDelivery.findFirst({
      where: {
        id: args.deliveryId,
        orgId: args.orgId,
        status: "Processing",
        attempts: args.attempts,
      },
      select: { policyId: true },
    });
    if (!delivery) return;
    const updated = await tx.gmailCustomerUpdateDelivery.updateMany({
      where: {
        id: args.deliveryId,
        orgId: args.orgId,
        status: "Processing",
        attempts: args.attempts,
      },
      data: {
        status: "Cancelled",
        payloadHash: args.payloadHash,
        nextAttemptAt: null,
        leaseExpiresAt: null,
        lastErrorCode: args.code.slice(0, 100),
      },
    });
    if (updated.count === 1 && args.pausePolicy) {
      await tx.gmailCustomerUpdatePolicy.updateMany({
        where: { id: delivery.policyId, orgId: args.orgId, enabled: true },
        data: {
          enabled: false,
          nextRunAt: null,
          attentionCode: args.code.slice(0, 100),
          attentionAt: now,
          settingsVersion: { increment: 1 },
        },
      });
    }
  });
}

async function finishNonSent(args: {
  orgId: string;
  deliveryId: string;
  attempts: number;
  payloadHash?: string;
  code: string;
  unknown: boolean;
  permanent: boolean;
  now?: Date;
}): Promise<void> {
  const now = args.now ?? new Date();
  await withOrg(args.orgId, async (tx) => {
    const delivery = await tx.gmailCustomerUpdateDelivery.findFirst({
      where: {
        id: args.deliveryId,
        orgId: args.orgId,
        status: "Processing",
        attempts: args.attempts,
      },
      select: { policyId: true, attempts: true },
    });
    if (!delivery) return;
    const pause =
      args.unknown ||
      args.permanent ||
      delivery.attempts >= GMAIL_CUSTOMER_UPDATE_MAX_SEND_ATTEMPTS;
    const retryIndex = Math.min(
      Math.max(delivery.attempts - 1, 0),
      GMAIL_CUSTOMER_UPDATE_RETRY_BACKOFF_MS.length - 1
    );
    const updated = await tx.gmailCustomerUpdateDelivery.updateMany({
      where: {
        id: args.deliveryId,
        orgId: args.orgId,
        status: "Processing",
        attempts: args.attempts,
      },
      data: {
        status: args.unknown ? "Unknown" : "Failed",
        payloadHash: args.payloadHash,
        nextAttemptAt: pause
          ? null
          : new Date(
              now.getTime() +
                GMAIL_CUSTOMER_UPDATE_RETRY_BACKOFF_MS[retryIndex]
            ),
        leaseExpiresAt: null,
        lastErrorCode: args.code.slice(0, 100),
      },
    });
    if (updated.count === 1 && pause) {
      await tx.gmailCustomerUpdatePolicy.updateMany({
        where: { id: delivery.policyId, orgId: args.orgId, enabled: true },
        data: {
          enabled: false,
          nextRunAt: null,
          attentionCode: args.unknown
            ? "send_unknown"
            : args.code.slice(0, 100),
          attentionAt: now,
          settingsVersion: { increment: 1 },
        },
      });
    }
  });
}

export function finishGmailCustomerUpdateFailed(args: {
  orgId: string;
  deliveryId: string;
  attempts: number;
  payloadHash?: string;
  code: string;
  permanent: boolean;
  now?: Date;
}): Promise<void> {
  return finishNonSent({ ...args, unknown: false });
}

export function finishGmailCustomerUpdateUnknown(args: {
  orgId: string;
  deliveryId: string;
  attempts: number;
  payloadHash?: string;
  code: string;
  now?: Date;
}): Promise<void> {
  return finishNonSent({
    ...args,
    unknown: true,
    permanent: true,
  });
}
