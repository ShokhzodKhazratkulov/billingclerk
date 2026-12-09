import "server-only";
import type { Prisma } from "@prisma/client";
import { logAction, type AuditInput } from "@/lib/audit";
import {
  canUseGmailConnection,
  GMAIL_ACCESS_MODES,
} from "@/lib/gmail/access";
import type { OrgSession } from "@/lib/require-auth";
import {
  GMAIL_CUSTOMER_UPDATE_INTERVALS,
  type GmailCustomerUpdateDeliveryDto,
  type GmailCustomerUpdateInterval,
  type GmailCustomerUpdatePolicyDto,
  type GmailCustomerUpdateStatus,
  type GmailCustomerUpdateWorkspaceDto,
} from "@/lib/gmail/customer-update-types";
import {
  normalizeCustomerUpdateAddresses,
  type GmailCustomerUpdatePolicyInput,
} from "@/lib/gmail/customer-update-validation";
import { GMAIL_INPUT_LIMITS } from "@/lib/gmail/types";
import { withOrg } from "@/lib/with-org";

const HISTORY_LIMIT = 50;
const gmailConnectionAccessSelect = {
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
} as const;

type PolicyMutationResult =
  | { kind: "ok"; policy: GmailCustomerUpdatePolicyDto }
  | {
      kind:
        | "not_found"
        | "stale"
        | "busy"
        | "resolution_required"
        | "load_terminal"
        | "attachment_unavailable"
        | "gmail_connection_unavailable";
    };

function interval(value: number): GmailCustomerUpdateInterval {
  return GMAIL_CUSTOMER_UPDATE_INTERVALS.includes(
    value as GmailCustomerUpdateInterval
  )
    ? (value as GmailCustomerUpdateInterval)
    : 120;
}

function policyDto(row: {
  id: string;
  loadId: string;
  gmailConnectionId: string;
  enabled: boolean;
  toAddresses: string[];
  ccAddresses: string[];
  intervalMinutes: number;
  inTransitOnly: boolean;
  suppressWhenDelayed: boolean;
  includeLatestGps: boolean;
  attachRateConfirmations: boolean;
  nextRunAt: Date | null;
  attentionCode: string | null;
  attentionAt: Date | null;
  settingsVersion: number;
  updatedAt: Date;
}): GmailCustomerUpdatePolicyDto {
  return {
    ...row,
    intervalMinutes: interval(row.intervalMinutes),
    nextRunAt: row.nextRunAt?.toISOString() ?? null,
    attentionAt: row.attentionAt?.toISOString() ?? null,
    updatedAt: row.updatedAt.toISOString(),
  };
}

function deliveryDto(row: {
  id: string;
  gmailConnectionId: string;
  connection: { emailAddress: string };
  status: string;
  scheduledFor: Date;
  toAddresses: string[];
  ccAddresses: string[];
  subject: string;
  body: string;
  sourceCheckinAt: Date | null;
  attachmentManifest: Prisma.JsonValue;
  attempts: number;
  lastErrorCode: string | null;
  gmailMessageId: string | null;
  gmailThreadId: string | null;
  sentAt: Date | null;
  resolution: string | null;
  resolvedAt: Date | null;
  createdAt: Date;
}): GmailCustomerUpdateDeliveryDto {
  return {
    id: row.id,
    gmailConnectionId: row.gmailConnectionId,
    gmailConnectionEmail: row.connection.emailAddress,
    status: row.status as GmailCustomerUpdateStatus,
    scheduledFor: row.scheduledFor.toISOString(),
    toAddresses: row.toAddresses,
    ccAddresses: row.ccAddresses,
    subject: row.subject,
    body: row.body,
    sourceCheckinAt: row.sourceCheckinAt?.toISOString() ?? null,
    attachmentCount: Array.isArray(row.attachmentManifest)
      ? row.attachmentManifest.length
      : 0,
    attempts: row.attempts,
    lastErrorCode: row.lastErrorCode,
    gmailMessageId: row.gmailMessageId,
    gmailThreadId: row.gmailThreadId,
    sentAt: row.sentAt?.toISOString() ?? null,
    resolution: row.resolution,
    resolvedAt: row.resolvedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function readGmailCustomerUpdateWorkspace(
  actor: OrgSession,
  loadId: string
): Promise<
  | { kind: "ok"; workspace: GmailCustomerUpdateWorkspaceDto }
  | { kind: "not_found" }
  | { kind: "forbidden" }
> {
  return withOrg(actor.orgId, async (tx) => {
    const load = await tx.load.findFirst({
      where: { id: loadId, orgId: actor.orgId },
      select: { id: true },
    });
    if (!load) return { kind: "not_found" as const };
    const policy = await tx.gmailCustomerUpdatePolicy.findUnique({
      where: { orgId_loadId: { orgId: actor.orgId, loadId } },
      include: {
        connection: { select: gmailConnectionAccessSelect },
        deliveries: {
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          take: HISTORY_LIMIT,
          include: {
            connection: { select: gmailConnectionAccessSelect },
          },
        },
      },
    });
    if (!policy) {
      return {
        kind: "ok" as const,
        workspace: { policy: null, deliveries: [] },
      };
    }
    const mayView = (connection: typeof policy.connection): boolean => {
      if (
        !(GMAIL_ACCESS_MODES as readonly string[]).includes(
          connection.accessMode
        )
      ) {
        return false;
      }
      return canUseGmailConnection(
        actor,
        {
          ...connection,
          accessMode:
            connection.accessMode as (typeof GMAIL_ACCESS_MODES)[number],
        },
        "view"
      );
    };
    if (!mayView(policy.connection)) {
      return { kind: "forbidden" as const };
    }
    const workspace: GmailCustomerUpdateWorkspaceDto = {
      policy: policyDto(policy),
      // A delivery's frozen body/recipients inherit the mailbox policy that
      // actually sent it, not whichever mailbox the policy uses today.
      deliveries: policy.deliveries
        .filter((delivery) => mayView(delivery.connection))
        .map(deliveryDto),
    };
    return { kind: "ok" as const, workspace };
  });
}

async function validateRequestedAttachments(
  tx: Prisma.TransactionClient,
  orgId: string,
  loadId: string
): Promise<boolean> {
  const documents = await tx.document.findMany({
    where: { orgId, loadId, kind: "ratecon" },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: GMAIL_INPUT_LIMITS.attachmentsPerMessage + 1,
    select: { sizeBytes: true },
  });
  if (
    documents.length === 0 ||
    documents.length > GMAIL_INPUT_LIMITS.attachmentsPerMessage
  ) {
    return false;
  }
  let knownTotal = 0;
  for (const document of documents) {
    if (
      document.sizeBytes != null &&
      document.sizeBytes > GMAIL_INPUT_LIMITS.attachmentBytes
    ) {
      return false;
    }
    knownTotal += document.sizeBytes ?? 0;
  }
  return knownTotal <= GMAIL_INPUT_LIMITS.attachmentTotalBytes;
}

export async function upsertGmailCustomerUpdatePolicy(args: {
  actor: OrgSession;
  loadId: string;
  input: GmailCustomerUpdatePolicyInput;
  audit?: Pick<AuditInput, "ip" | "userAgent">;
  now?: Date;
}): Promise<PolicyMutationResult> {
  const { actor, loadId, input } = args;
  const now = args.now ?? new Date();
  const toAddresses = normalizeCustomerUpdateAddresses(input.toAddresses);
  const ccAddresses = normalizeCustomerUpdateAddresses(input.ccAddresses);
  return withOrg(actor.orgId, async (tx) => {
    const locked = await tx.$queryRaw<Array<{ id: string; status: string }>>`
      SELECT id, status FROM "Load"
      WHERE id = ${loadId} AND "orgId" = ${actor.orgId}
      FOR UPDATE
    `;
    const load = locked[0];
    if (!load) return { kind: "not_found" as const };
    // Serialize policy authorization with disconnect/re-auth state changes.
    // A route-level access check is UX; this in-transaction check is the
    // load-bearing server invariant for every caller of this function.
    if (input.enabled) {
      const activeConnections = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id
        FROM "GmailConnection"
        WHERE id = ${input.gmailConnectionId}
          AND "orgId" = ${actor.orgId}
          AND status = 'Active'
        FOR SHARE
      `;
      if (activeConnections.length === 0) {
        return { kind: "gmail_connection_unavailable" as const };
      }
    }
    if (
      input.enabled &&
      (load.status === "Delivered" || load.status === "Cancelled")
    ) {
      return { kind: "load_terminal" as const };
    }
    if (
      input.enabled &&
      input.attachRateConfirmations &&
      !(await validateRequestedAttachments(tx, actor.orgId, loadId))
    ) {
      return { kind: "attachment_unavailable" as const };
    }

    const existing = await tx.gmailCustomerUpdatePolicy.findUnique({
      where: { orgId_loadId: { orgId: actor.orgId, loadId } },
    });
    if (
      existing &&
      (input.settingsVersion == null ||
        input.settingsVersion !== existing.settingsVersion)
    ) {
      return { kind: "stale" as const };
    }
    if (existing) {
      const open = await tx.gmailCustomerUpdateDelivery.findFirst({
        where: {
          orgId: actor.orgId,
          policyId: existing.id,
          OR: [
            { status: "Processing" },
            { status: "Unknown", resolution: null },
          ],
        },
        select: { status: true },
      });
      if (open?.status === "Processing") return { kind: "busy" as const };
      if (open?.status === "Unknown") {
        return { kind: "resolution_required" as const };
      }
      await tx.gmailCustomerUpdateDelivery.updateMany({
        where: {
          orgId: actor.orgId,
          policyId: existing.id,
          status: { in: ["Pending", "Failed"] },
        },
        data: {
          status: "Cancelled",
          nextAttemptAt: null,
          leaseExpiresAt: null,
          lastErrorCode: "policy_changed",
        },
      });
    }

    const values = {
      gmailConnectionId: input.gmailConnectionId,
      enabled: input.enabled,
      toAddresses,
      ccAddresses,
      intervalMinutes: input.intervalMinutes,
      inTransitOnly: input.inTransitOnly,
      suppressWhenDelayed: input.suppressWhenDelayed,
      includeLatestGps: input.includeLatestGps,
      attachRateConfirmations: input.attachRateConfirmations,
      // An ordinary settings save must not reset an active cadence and create
      // an immediate duplicate update. Only a disabled→enabled transition (or
      // first creation) starts from now.
      nextRunAt: input.enabled
        ? existing?.enabled && existing.nextRunAt
          ? existing.nextRunAt
          : now
        : null,
      attentionCode: null,
      attentionAt: null,
      authorizedByUserId: actor.userId,
      authorizedByEmail: actor.email,
      authorizedByRole: actor.role,
    };
    const saved = existing
      ? await tx.gmailCustomerUpdatePolicy.update({
          where: { id: existing.id },
          data: { ...values, settingsVersion: { increment: 1 } },
        })
      : await tx.gmailCustomerUpdatePolicy.create({
          data: {
            orgId: actor.orgId,
            loadId,
            ...values,
          },
        });
    await logAction(
      actor,
      {
        action: input.enabled
          ? existing
            ? "gmail.customer_update.policy_update"
            : "gmail.customer_update.policy_enable"
          : "gmail.customer_update.policy_pause",
        entityType: "Load",
        entityId: loadId,
        route: "PATCH /api/loads/[id]/customer-updates",
        ip: args.audit?.ip,
        userAgent: args.audit?.userAgent,
        changes: {
          after: {
            enabled: input.enabled,
            gmailConnectionId: input.gmailConnectionId,
            recipientCount: toAddresses.length + ccAddresses.length,
            intervalMinutes: input.intervalMinutes,
            inTransitOnly: input.inTransitOnly,
            suppressWhenDelayed: input.suppressWhenDelayed,
            includeLatestGps: input.includeLatestGps,
            attachRateConfirmations: input.attachRateConfirmations,
          },
        },
      },
      tx
    );
    return { kind: "ok" as const, policy: policyDto(saved) };
  });
}

/** Used by the Gmail disconnect transaction; no network and no nested withOrg. */
export async function pauseCustomerUpdatesForConnectionTx(
  tx: Prisma.TransactionClient,
  orgId: string,
  gmailConnectionId: string,
  now = new Date()
): Promise<number> {
  const policies = await tx.gmailCustomerUpdatePolicy.findMany({
    where: { orgId, gmailConnectionId, enabled: true },
    select: { id: true },
  });
  const policyIds = policies.map((policy) => policy.id);
  if (policyIds.length === 0) return 0;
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
      lastErrorCode: "gmail_connection_revoked",
    },
  });
  const changed = await tx.gmailCustomerUpdatePolicy.updateMany({
    where: { orgId, id: { in: policyIds }, enabled: true },
    data: {
      enabled: false,
      nextRunAt: null,
      attentionCode: "gmail_connection_revoked",
      attentionAt: now,
      settingsVersion: { increment: 1 },
    },
  });
  return changed.count;
}
