import "server-only";

import { logAction } from "@/lib/audit";
import { captureError } from "@/lib/observe";
import { isUniqueViolation } from "@/lib/prisma-errors";
import type { OrgSession } from "@/lib/require-auth";
import { withOrg } from "@/lib/with-org";
import type { InvoiceDelivery } from "@/lib/invoice-delivery-shared";
import type { Prisma } from "@prisma/client";

const CLAIM_KIND = "invoice-manual-resend";
const SUCCESS_KIND = "invoice-delivery-sent-email";
const RESET_KIND = "invoice-delivery-reset";
const DELIVERY_INDEX_LIMIT = 1_000;

function invoiceIdentity(invoiceNumber: string | null): string {
  return invoiceNumber === null ? "~" : Buffer.from(invoiceNumber).toString("base64url");
}

function successKey(loadId: string, invoiceNumber: string | null, requestId: string): string {
  return `${loadId}:${invoiceIdentity(invoiceNumber)}:${requestId}`;
}

function loadIdFromKey(key: string): string | null {
  const separator = key.indexOf(":");
  return separator > 0 ? key.slice(0, separator) : null;
}

/** Claim key is scoped to the CLAIMING USER: two same-org users who somehow
 *  present the same client-minted UUID are two separate intents, and one user
 *  can never consume (suppress) another's idempotency key. */
function claimKey(loadId: string, userId: string, requestId: string): string {
  return `${loadId}:${userId}:${requestId}`;
}

export async function claimInvoiceResend(
  orgId: string,
  loadId: string,
  userId: string,
  requestId: string
): Promise<boolean> {
  try {
    await withOrg(orgId, (tx) => tx.notificationLog.create({
      data: { orgId, kind: CLAIM_KIND, dedupeKey: claimKey(loadId, userId, requestId) },
    }));
    return true;
  } catch (error) {
    if (isUniqueViolation(error)) return false;
    throw error;
  }
}

/**
 * Release a claim after a DEFINITIVE non-send (no transport was attempted), so
 * the same requestId stays retry-safe for its owner once the preflight problem
 * (missing/unverified email, unbilled load, org opt-out) is fixed. NEVER called
 * for an ambiguous transport failure — that claim must stay, or a retry could
 * double-bill the broker. Best-effort: a failed delete just leaves the claim in
 * place, which is the fail-safe direction.
 */
export async function releaseInvoiceResendClaim(
  orgId: string,
  loadId: string,
  userId: string,
  requestId: string
): Promise<void> {
  try {
    await withOrg(orgId, (tx) => tx.notificationLog.deleteMany({
      where: { orgId, kind: CLAIM_KIND, dedupeKey: claimKey(loadId, userId, requestId) },
    }));
  } catch (error) {
    captureError(error, { scope: "invoice-resend.release", extra: { orgId, loadId } });
  }
}

/** Success-only ledger; a claim row alone records an attempt, not a send. */
export async function recordInvoiceDeliverySuccess(
  orgId: string,
  loadId: string,
  invoiceNumber: string | null,
  requestId: string,
  actor: OrgSession
): Promise<boolean> {
  try {
    await withOrg(orgId, async (tx) => {
      await tx.notificationLog.create({
        data: { orgId, kind: SUCCESS_KIND, dedupeKey: successKey(loadId, invoiceNumber, requestId) },
      });
      await logAction(actor, {
        action: "invoice.resend",
        entityType: "Load",
        entityId: loadId,
        changes: { channel: "email", invoiceNumber },
        route: "/api/invoices/resend",
      }, tx);
    });
    return true;
  } catch (error) {
    if (isUniqueViolation(error)) return true;
    captureError(error, {
      scope: "invoice-delivery.record",
      extra: { orgId, loadId },
    });
    return false;
  }
}

/** Functional reset marker: unlike AuditLog, this write must succeed or the revert rolls back. */
export async function recordInvoiceDeliveryReset(
  tx: Prisma.TransactionClient,
  orgId: string,
  loadId: string,
  now = new Date()
): Promise<void> {
  await tx.notificationLog.upsert({
    where: { orgId_kind_dedupeKey: { orgId, kind: RESET_KIND, dedupeKey: loadId } },
    create: { orgId, kind: RESET_KIND, dedupeKey: loadId, createdAt: now },
    update: { createdAt: now },
  });
}

/** Newest success for each load's current invoice identity; legacy rows honor resets. */
export async function readInvoiceDeliveryIndex(orgId: string): Promise<InvoiceDelivery[]> {
  const { logs, resets, currentFinancials } = await withOrg(orgId, async (tx) => {
    // One newest row per (loadId, invoiceIdentity) — NOT "newest 1000 rows
    // org-wide". A flat newest-N window rolls the last-sent record off the
    // board for a still-unpaid invoice once the org accumulates N resend
    // events; DISTINCT ON keeps exactly the rows the scan below can use (it
    // needs the newest row per identity to honor resets and identity changes),
    // so the LIMIT now only bites at 1000+ distinct load-identity pairs.
    // dedupeKey is `loadId:identityB64:requestId`; neither cuid loadIds nor
    // base64url identities contain ":", so split_part is unambiguous.
    const deliveryLogs = await tx.$queryRaw<Array<{ dedupeKey: string; createdAt: Date }>>`
      SELECT DISTINCT ON (split_part("dedupeKey", ':', 1), split_part("dedupeKey", ':', 2))
        "dedupeKey", "createdAt"
      FROM "NotificationLog"
      WHERE "orgId" = ${orgId} AND "kind" = ${SUCCESS_KIND}
      ORDER BY split_part("dedupeKey", ':', 1), split_part("dedupeKey", ':', 2), "createdAt" DESC
      LIMIT ${DELIVERY_INDEX_LIMIT}
    `;
    // DISTINCT ON returns load-then-identity order; the consumer scan expects
    // newest-first (it takes the FIRST usable row per load), so re-sort here.
    deliveryLogs.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    const loadIds = [...new Set(deliveryLogs.flatMap((log) => {
      const loadId = loadIdFromKey(log.dedupeKey);
      return loadId ? [loadId] : [];
    }))];
    if (loadIds.length === 0) return { logs: deliveryLogs, resets: [], currentFinancials: [] };
    const [resetRows, financials] = await Promise.all([
      tx.notificationLog.findMany({
        where: { orgId, kind: RESET_KIND, dedupeKey: { in: loadIds } },
        select: { dedupeKey: true, createdAt: true },
      }),
      tx.financials.findMany({
        where: { orgId, loadId: { in: loadIds } },
        select: { loadId: true, invoiceNumber: true },
      }),
    ]);
    return { logs: deliveryLogs, resets: resetRows, currentFinancials: financials };
  });
  const resetAt = new Map(resets.map((row) => [row.dedupeKey, row.createdAt]));
  const currentIdentity = new Map(currentFinancials.map((row) => [row.loadId, invoiceIdentity(row.invoiceNumber)]));
  const seen = new Set<string>();
  const deliveries: InvoiceDelivery[] = [];
  for (const log of logs) {
    const separator = log.dedupeKey.indexOf(":");
    if (separator <= 0) continue;
    const loadId = log.dedupeKey.slice(0, separator);
    if (seen.has(loadId)) continue;
    const reset = resetAt.get(loadId);
    if (reset && log.createdAt <= reset) continue;
    const remainder = log.dedupeKey.slice(separator + 1);
    const identitySeparator = remainder.indexOf(":");
    if (identitySeparator < 0) {
    } else if (remainder.slice(0, identitySeparator) !== currentIdentity.get(loadId)) {
      continue;
    }
    seen.add(loadId);
    deliveries.push({ loadId, sentAt: log.createdAt.toISOString() });
  }
  return deliveries;
}
