import "server-only";
import type { Prisma } from "@prisma/client";
import {
  renderGmailCustomerUpdate,
  type CustomerUpdateGpsFact,
} from "@/lib/gmail/customer-update-render";
import {
  GMAIL_CUSTOMER_UPDATE_DELIVERY_LEASE_MS,
  GMAIL_CUSTOMER_UPDATE_MAX_SEND_ATTEMPTS,
} from "@/lib/gmail/customer-update-runtime";
import { GMAIL_INPUT_LIMITS } from "@/lib/gmail/types";
import { withOrg } from "@/lib/with-org";

export interface GmailCustomerUpdateWorkItem {
  orgId: string;
  deliveryId: string;
  policyId: string;
  loadId: string;
  gmailConnectionId: string;
  authorizedByUserId: string;
  authorizedByEmail: string;
  authorizedByRole: string;
  policySettingsVersion: number;
  toAddresses: string[];
  ccAddresses: string[];
  subject: string;
  body: string;
  attachmentManifest: Prisma.JsonValue;
  attempts: number;
  leaseExpiresAt: Date;
}
export interface GmailCustomerUpdateClaimResult {
  work: GmailCustomerUpdateWorkItem | null;
  paused: number;
  recovered: number;
}
function requestId(deliveryId: string): string {
  return `customer-update:${deliveryId}`;
}
function toWorkItem(row: {
  id: string;
  orgId: string;
  policyId: string;
  loadId: string;
  gmailConnectionId: string;
  policySettingsVersion: number;
  toAddresses: string[];
  ccAddresses: string[];
  subject: string;
  body: string;
  attachmentManifest: Prisma.JsonValue;
  attempts: number;
  leaseExpiresAt: Date | null;
  policy: {
    enabled: boolean;
    settingsVersion: number;
    authorizedByUserId: string;
    authorizedByEmail: string;
    authorizedByRole: string;
  };
}): GmailCustomerUpdateWorkItem | null {
  if (
    !row.leaseExpiresAt ||
    !row.policy.enabled ||
    row.policySettingsVersion !== row.policy.settingsVersion
  ) {
    return null;
  }
  return {
    orgId: row.orgId,
    deliveryId: row.id,
    policyId: row.policyId,
    loadId: row.loadId,
    gmailConnectionId: row.gmailConnectionId,
    authorizedByUserId: row.policy.authorizedByUserId,
    authorizedByEmail: row.policy.authorizedByEmail,
    authorizedByRole: row.policy.authorizedByRole,
    policySettingsVersion: row.policySettingsVersion,
    toAddresses: row.toAddresses,
    ccAddresses: row.ccAddresses,
    subject: row.subject,
    body: row.body,
    attachmentManifest: row.attachmentManifest,
    attempts: row.attempts,
    leaseExpiresAt: row.leaseExpiresAt,
  };
}

async function reconcileStaleProcessing(
  tx: Prisma.TransactionClient,
  orgId: string,
  now: Date
): Promise<number> {
  const stale = await tx.gmailCustomerUpdateDelivery.findMany({
    where: {
      orgId,
      status: "Processing",
      leaseExpiresAt: { lte: now },
    },
    include: { policy: true },
    orderBy: [{ leaseExpiresAt: "asc" }, { id: "asc" }],
    take: 10,
  });
  let recovered = 0;
  for (const delivery of stale) {
    if (!delivery.leaseExpiresAt) continue;
    const recoveryWhere = {
      id: delivery.id,
      orgId,
      status: "Processing",
      attempts: delivery.attempts,
      leaseExpiresAt: delivery.leaseExpiresAt,
      updatedAt: delivery.updatedAt,
    } as const;
    const attempt = await tx.gmailSendAttempt.findUnique({
      where: {
        gmailConnectionId_userId_requestId: {
          gmailConnectionId: delivery.gmailConnectionId,
          userId: delivery.policy.authorizedByUserId,
          requestId: requestId(delivery.id),
        },
      },
    });
    if (attempt?.status === "Sent" && attempt.gmailMessageId && attempt.gmailThreadId) {
      const updated = await tx.gmailCustomerUpdateDelivery.updateMany({
        where: recoveryWhere,
        data: {
          status: "Sent",
          gmailMessageId: attempt.gmailMessageId,
          gmailThreadId: attempt.gmailThreadId,
          sentAt: attempt.updatedAt,
          leaseExpiresAt: null,
          nextAttemptAt: null,
          lastErrorCode: null,
        },
      });
      recovered += updated.count;
      continue;
    }
    if (!attempt || attempt.status === "Failed") {
      const exhausted =
        delivery.attempts >= GMAIL_CUSTOMER_UPDATE_MAX_SEND_ATTEMPTS;
      const updated = await tx.gmailCustomerUpdateDelivery.updateMany({
        where: recoveryWhere,
        data: {
          status: "Failed",
          nextAttemptAt: exhausted ? null : now,
          leaseExpiresAt: null,
          lastErrorCode: exhausted
            ? "send_attempts_exhausted"
            : attempt
              ? "worker_stale_after_definite_failure"
              : "worker_stale_before_gmail_claim",
        },
      });
      if (updated.count === 1 && exhausted) {
        await tx.gmailCustomerUpdatePolicy.update({
          where: { id: delivery.policyId },
          data: {
            enabled: false,
            nextRunAt: null,
            attentionCode: "send_attempts_exhausted",
            attentionAt: now,
            settingsVersion: { increment: 1 },
          },
        });
      }
      recovered += updated.count;
      continue;
    }
    const updated = await tx.gmailCustomerUpdateDelivery.updateMany({
      where: recoveryWhere,
      data: {
        status: "Unknown",
        nextAttemptAt: null,
        leaseExpiresAt: null,
        lastErrorCode: "worker_stale_send_unknown",
      },
    });
    if (updated.count === 1) {
      await tx.gmailCustomerUpdatePolicy.update({
        where: { id: delivery.policyId },
        data: {
          enabled: false,
          nextRunAt: null,
          attentionCode: "send_unknown",
          attentionAt: now,
          settingsVersion: { increment: 1 },
        },
      });
      recovered += 1;
    }
  }
  return recovered;
}

async function claimExistingDelivery(
  tx: Prisma.TransactionClient,
  orgId: string,
  now: Date
): Promise<GmailCustomerUpdateWorkItem | null> {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT d.id
    FROM "GmailCustomerUpdateDelivery" d
    JOIN "GmailCustomerUpdatePolicy" p
      ON p.id = d."policyId" AND p."orgId" = d."orgId"
    JOIN "GmailConnection" c
      ON c.id = d."gmailConnectionId" AND c."orgId" = d."orgId"
    WHERE d."orgId" = ${orgId}
      AND p.enabled = true
      AND p."settingsVersion" = d."policySettingsVersion"
      AND c.status = 'Active'
      AND d.attempts < ${GMAIL_CUSTOMER_UPDATE_MAX_SEND_ATTEMPTS}
      AND (
        (d.status = 'Pending' AND (d."nextAttemptAt" IS NULL OR d."nextAttemptAt" <= ${now}))
        OR
        (d.status = 'Failed' AND d."nextAttemptAt" <= ${now})
      )
    ORDER BY COALESCE(d."nextAttemptAt", d."scheduledFor"), d.id
    -- Serialize the delivery claim with policy edits/disconnects. Locking only
    -- d leaves a gap where p can be disabled after this predicate is evaluated
    -- but before the delivery becomes Processing.
    FOR UPDATE OF d, p SKIP LOCKED
    LIMIT 1
  `;
  const id = rows[0]?.id;
  if (!id) return null;
  const delivery = await tx.gmailCustomerUpdateDelivery.findFirst({
    where: { id, orgId },
    include: { policy: true },
  });
  if (!delivery) return null;
  const leaseExpiresAt = new Date(
    now.getTime() + GMAIL_CUSTOMER_UPDATE_DELIVERY_LEASE_MS
  );
  const claimed = await tx.gmailCustomerUpdateDelivery.updateMany({
    where: {
      id,
      orgId,
      status: { in: ["Pending", "Failed"] },
      policySettingsVersion: delivery.policy.settingsVersion,
    },
    data: {
      status: "Processing",
      attempts: { increment: 1 },
      nextAttemptAt: null,
      leaseExpiresAt,
      lastErrorCode: null,
    },
  });
  if (claimed.count !== 1) return null;
  return toWorkItem({
    ...delivery,
    attempts: delivery.attempts + 1,
    leaseExpiresAt,
  });
}

function attachmentError(
  documents: Array<{ id: string; sha256: string; sizeBytes: number | null }>
): string | null {
  if (documents.length === 0) return "rate_confirmation_missing";
  if (documents.length > GMAIL_INPUT_LIMITS.attachmentsPerMessage) {
    return "too_many_rate_confirmations";
  }
  let total = 0;
  for (const document of documents) {
    if (
      document.sizeBytes != null &&
      document.sizeBytes > GMAIL_INPUT_LIMITS.attachmentBytes
    ) {
      return "rate_confirmation_too_large";
    }
    total += document.sizeBytes ?? 0;
  }
  return total > GMAIL_INPUT_LIMITS.attachmentTotalBytes
    ? "rate_confirmations_too_large"
    : null;
}

function loadIsEligibleForPolicy(
  policy: {
    inTransitOnly: boolean;
    suppressWhenDelayed: boolean;
  },
  load: { status: string; delayReason: string | null }
): boolean {
  const eligibleStatus = policy.inTransitOnly
    ? load.status === "InTransit"
    : load.status === "Pending" || load.status === "InTransit";
  return (
    eligibleStatus &&
    (!policy.suppressWhenDelayed || load.delayReason === null)
  );
}

async function cancelPendingAndFailedDeliveries(
  tx: Prisma.TransactionClient,
  orgId: string,
  policyIds: string[],
  code: string
): Promise<void> {
  if (policyIds.length === 0) return;
  await tx.gmailCustomerUpdateDelivery.updateMany({
    where: {
      orgId,
      policyId: { in: policyIds },
      status: { in: ["Pending", "Failed"] },
    },
    data: {
      status: "Cancelled",
      nextAttemptAt: null,
      leaseExpiresAt: null,
      lastErrorCode: code,
    },
  });
}

async function enqueueDuePolicy(
  tx: Prisma.TransactionClient,
  orgId: string,
  now: Date
): Promise<{ work: GmailCustomerUpdateWorkItem | null; paused: number }> {
  const due = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT p.id
    FROM "GmailCustomerUpdatePolicy" p
    JOIN "Load" l ON l.id = p."loadId" AND l."orgId" = p."orgId"
    JOIN "GmailConnection" c
      ON c.id = p."gmailConnectionId" AND c."orgId" = p."orgId"
    WHERE p."orgId" = ${orgId}
      AND p.enabled = true
      AND p."nextRunAt" <= ${now}
      AND c.status = 'Active'
      AND (
        (p."inTransitOnly" = true AND l.status = 'InTransit')
        OR
        (p."inTransitOnly" = false AND l.status IN ('Pending', 'InTransit'))
      )
      AND (p."suppressWhenDelayed" = false OR l."delayReason" IS NULL)
      AND NOT EXISTS (
        SELECT 1 FROM "GmailCustomerUpdateDelivery" d
        WHERE d."policyId" = p.id
          AND d.status IN ('Pending', 'Processing', 'Failed')
      )
      AND NOT EXISTS (
        SELECT 1 FROM "GmailCustomerUpdateDelivery" d
        WHERE d."policyId" = p.id
          AND d.status = 'Unknown'
          AND d.resolution IS NULL
      )
    ORDER BY p."nextRunAt", p.id
    FOR UPDATE OF p SKIP LOCKED
    LIMIT 1
  `;
  const id = due[0]?.id;
  if (!id) return { work: null, paused: 0 };
  const policy = await tx.gmailCustomerUpdatePolicy.findFirst({
    where: { id, orgId, enabled: true },
    include: {
      org: { select: { name: true } },
      load: {
        select: {
          id: true,
          loadNumber: true,
          status: true,
          origin: true,
          destination: true,
          pickupDate: true,
          promisedDeliveryDate: true,
          delayReason: true,
          checkins: {
            where: { source: "gps" },
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
            take: 20,
            select: {
              id: true,
              lat: true,
              lng: true,
              accuracy: true,
              createdAt: true,
            },
          },
          documents: {
            where: { kind: "ratecon" },
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
            take: GMAIL_INPUT_LIMITS.attachmentsPerMessage + 1,
            select: { id: true, sha256: true, sizeBytes: true },
          },
        },
      },
    },
  });
  if (!policy?.nextRunAt) return { work: null, paused: 0 };
  // The candidate query and this relation read are separate statements under
  // READ COMMITTED. A dispatcher may change the load between them, so the
  // initial predicate is only a candidate hint, never send authorization.
  if (
    policy.load.status === "Delivered" ||
    policy.load.status === "Cancelled"
  ) {
    await tx.gmailCustomerUpdatePolicy.update({
      where: { id: policy.id },
      data: {
        enabled: false,
        nextRunAt: null,
        attentionCode: "load_terminal",
        attentionAt: now,
        settingsVersion: { increment: 1 },
      },
    });
    await cancelPendingAndFailedDeliveries(
      tx,
      orgId,
      [policy.id],
      "load_terminal"
    );
    return { work: null, paused: 1 };
  }
  if (!loadIsEligibleForPolicy(policy, policy.load)) {
    return { work: null, paused: 0 };
  }
  const latest = policy.load.checkins.find(
    (
      checkin
    ): checkin is typeof checkin & { lat: number; lng: number } =>
      checkin.lat != null && checkin.lng != null
  );
  const latestGps: CustomerUpdateGpsFact | null = latest
    ? {
        id: latest.id,
        lat: latest.lat,
        lng: latest.lng,
        accuracy: latest.accuracy,
        createdAt: latest.createdAt,
      }
    : null;
  const rendered = renderGmailCustomerUpdate({
    organizationName: policy.org.name,
    loadId: policy.load.id,
    loadNumber: policy.load.loadNumber,
    status: policy.load.status,
    origin: policy.load.origin,
    destination: policy.load.destination,
    pickupDate: policy.load.pickupDate,
    promisedDeliveryDate: policy.load.promisedDeliveryDate,
    delayReason: policy.suppressWhenDelayed
      ? null
      : policy.load.delayReason,
    includeLatestGps: policy.includeLatestGps,
    latestGps,
  });
  const scheduledFor = policy.nextRunAt;
  const manifest = policy.attachRateConfirmations
    ? policy.load.documents.map((document) => ({
        documentId: document.id,
        sha256: document.sha256,
      }))
    : [];
  const documentError = policy.attachRateConfirmations
    ? attachmentError(policy.load.documents)
    : null;
  if (documentError) {
    await tx.gmailCustomerUpdateDelivery.create({
      data: {
        orgId,
        policyId: policy.id,
        gmailConnectionId: policy.gmailConnectionId,
        loadId: policy.loadId,
        policySettingsVersion: policy.settingsVersion,
        scheduledFor,
        toAddresses: policy.toAddresses,
        ccAddresses: policy.ccAddresses,
        subject: rendered.subject,
        body: rendered.body,
        sourceCheckinId: latestGps?.id ?? null,
        sourceCheckinAt: latestGps?.createdAt ?? null,
        attachmentManifest: manifest,
        status: "Failed",
        lastErrorCode: documentError,
      },
    });
    await tx.gmailCustomerUpdatePolicy.update({
      where: { id: policy.id },
      data: {
        enabled: false,
        nextRunAt: null,
        attentionCode: documentError,
        attentionAt: now,
        settingsVersion: { increment: 1 },
      },
    });
    return { work: null, paused: 1 };
  }

  const delivery = await tx.gmailCustomerUpdateDelivery.create({
    data: {
      orgId,
      policyId: policy.id,
      gmailConnectionId: policy.gmailConnectionId,
      loadId: policy.loadId,
      policySettingsVersion: policy.settingsVersion,
      scheduledFor,
      toAddresses: policy.toAddresses,
      ccAddresses: policy.ccAddresses,
      subject: rendered.subject,
      body: rendered.body,
      sourceCheckinId: latestGps?.id ?? null,
      sourceCheckinAt: latestGps?.createdAt ?? null,
      attachmentManifest: manifest,
      status: "Processing",
      attempts: 1,
      leaseExpiresAt: new Date(
        now.getTime() + GMAIL_CUSTOMER_UPDATE_DELIVERY_LEASE_MS
      ),
    },
    include: { policy: true },
  });
  const nextBase = Math.max(now.getTime(), scheduledFor.getTime());
  await tx.gmailCustomerUpdatePolicy.update({
    where: { id: policy.id },
    data: {
      nextRunAt: new Date(
        nextBase + policy.intervalMinutes * 60_000
      ),
    },
  });
  return { work: toWorkItem(delivery), paused: 0 };
}

export async function claimNextGmailCustomerUpdate(
  orgId: string,
  now = new Date()
): Promise<GmailCustomerUpdateClaimResult> {
  return withOrg(orgId, async (tx) => {
    const recovered = await reconcileStaleProcessing(tx, orgId, now);
    const terminalPolicies = await tx.$queryRaw<Array<{ id: string }>>`
      UPDATE "GmailCustomerUpdatePolicy" p
      SET enabled = false,
          "nextRunAt" = NULL,
          "attentionCode" = 'load_terminal',
          "attentionAt" = ${now},
          "settingsVersion" = p."settingsVersion" + 1,
          "updatedAt" = ${now}
      FROM "Load" l
      WHERE p."orgId" = ${orgId}
        AND p.enabled = true
        AND l.id = p."loadId"
        AND l."orgId" = p."orgId"
        AND l.status IN ('Delivered', 'Cancelled')
      RETURNING p.id
    `;
    await cancelPendingAndFailedDeliveries(
      tx,
      orgId,
      terminalPolicies.map((policy) => policy.id),
      "load_terminal"
    );
    const inactiveConnectionPolicies = await tx.$queryRaw<
      Array<{ id: string }>
    >`
      UPDATE "GmailCustomerUpdatePolicy" p
      SET enabled = false,
          "nextRunAt" = NULL,
          "attentionCode" = 'gmail_connection_not_active',
          "attentionAt" = ${now},
          "settingsVersion" = p."settingsVersion" + 1,
          "updatedAt" = ${now}
      FROM "GmailConnection" c
      WHERE p."orgId" = ${orgId}
        AND p.enabled = true
        AND c.id = p."gmailConnectionId"
        AND c."orgId" = p."orgId"
        AND c.status <> 'Active'
      RETURNING p.id
    `;
    await cancelPendingAndFailedDeliveries(
      tx,
      orgId,
      inactiveConnectionPolicies.map((policy) => policy.id),
      "gmail_connection_not_active"
    );
    const pausedBeforeClaim =
      terminalPolicies.length + inactiveConnectionPolicies.length;
    const existing = await claimExistingDelivery(tx, orgId, now);
    if (existing) {
      return {
        work: existing,
        paused: pausedBeforeClaim,
        recovered,
      };
    }
    const enqueued = await enqueueDuePolicy(tx, orgId, now);
    return {
      work: enqueued.work,
      paused: pausedBeforeClaim + enqueued.paused,
      recovered,
    };
  });
}
