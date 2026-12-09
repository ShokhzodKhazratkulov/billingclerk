import { takeAdvisoryXactLock } from "@/lib/advisory-lock";
import { isUniqueViolation } from "@/lib/prisma-errors";
import { withOrg } from "@/lib/with-org";
import { captureError } from "@/lib/observe";
import { systemActor } from "@/lib/audit";
import { logActionCritical } from "@/lib/audit-critical";
import type { OrgSession } from "@/lib/require-auth";

const MANUAL_ATTEMPT_KIND = "statement-manual-resend";
const AUTO_ATTEMPT_KIND = "statement-auto-send";
const FAILURE_KIND = "statement-delivery-failed";
const SENT_EMAIL_KIND = "statement-delivery-sent-email";
const SENT_TELEGRAM_KIND = "statement-delivery-sent-telegram";

type StatementDeliveryAttempt = "manual" | "auto";

function attemptKind(mode: StatementDeliveryAttempt): string {
  return mode === "manual" ? MANUAL_ATTEMPT_KIND : AUTO_ATTEMPT_KIND;
}

/**
 * At-most-once claim for one statement delivery intent. A different request id
 * is allowed only after every older attempt has a terminal receipt: sent or a
 * provider-confirmed/pre-transport failure. An unmatched attempt is Unknown and
 * blocks retries because the provider may have accepted the prior request.
 */
async function claimStatementDelivery(
  orgId: string,
  settlementId: string,
  requestId: string,
  mode: StatementDeliveryAttempt
): Promise<boolean> {
  try {
    return await withOrg(orgId, async (tx) => {
      // Different request ids are different unique rows, so the DB unique key
      // alone cannot serialize two simultaneous clicks. Lock one settlement's
      // claim stream before inspecting its attempt/receipt ledger.
      await takeAdvisoryXactLock(
        tx,
        `statement-resend:${orgId}:${settlementId}`
      );
      const prior = await tx.notificationLog.findMany({
        where: {
          orgId,
          dedupeKey: { startsWith: `${settlementId}:` },
          kind: {
            in: [
              MANUAL_ATTEMPT_KIND,
              AUTO_ATTEMPT_KIND,
              FAILURE_KIND,
              SENT_EMAIL_KIND,
              SENT_TELEGRAM_KIND,
            ],
          },
        },
        select: { kind: true, dedupeKey: true },
      });
      const terminalKeys = new Set(
        prior
          .filter((row) => row.kind === FAILURE_KIND || row.kind.startsWith("statement-delivery-sent-"))
          .map((row) => row.dedupeKey)
      );
      if (prior.some(
        (row) =>
          (row.kind === MANUAL_ATTEMPT_KIND || row.kind === AUTO_ATTEMPT_KIND) &&
          !terminalKeys.has(row.dedupeKey)
      )) return false;

      await tx.notificationLog.create({
        data: {
          orgId,
          kind: attemptKind(mode),
          dedupeKey: `${settlementId}:${requestId}`,
        },
      });
      return true;
    });
  } catch (error) {
    if (isUniqueViolation(error)) return false;
    throw error;
  }
}

export function claimStatementResend(
  orgId: string,
  settlementId: string,
  requestId: string
): Promise<boolean> {
  return claimStatementDelivery(orgId, settlementId, requestId, "manual");
}

export function claimAutomaticStatementDelivery(
  orgId: string,
  settlementId: string,
  requestId = "auto-finalize"
): Promise<boolean> {
  return claimStatementDelivery(orgId, settlementId, requestId, "auto");
}

/**
 * Close a claim after a known non-send. This is deliberately a durable terminal
 * row rather than deleting the attempt: support can distinguish Failed from an
 * unmatched/Unknown attempt, and a later click with a new request id may retry.
 */
export async function recordStatementDeliveryFailure(
  orgId: string,
  settlementId: string,
  requestId: string
): Promise<boolean> {
  try {
    await withOrg(orgId, (tx) => tx.notificationLog.create({
      data: {
        orgId,
        kind: FAILURE_KIND,
        dedupeKey: `${settlementId}:${requestId}`,
      },
    }));
    return true;
  } catch (error) {
    if (isUniqueViolation(error)) return true;
    captureError(error, {
      scope: "statement-delivery.failure-record",
      extra: { orgId, settlementId },
    });
    return false;
  }
}

/** Success-only ledger. Claim rows are attempts; only this row means sent. */
export async function recordStatementDeliverySuccess(
  orgId: string,
  settlementId: string,
  requestId: string,
  channel: "email" | "telegram",
  actor?: OrgSession
): Promise<boolean> {
  try {
    await withOrg(orgId, async (tx) => {
      await tx.notificationLog.create({
        data: {
          orgId,
          kind: channel === "email" ? SENT_EMAIL_KIND : SENT_TELEGRAM_KIND,
          dedupeKey: `${settlementId}:${requestId}`,
        },
      });
      await logActionCritical(actor ?? systemActor(orgId, "statement-email"), {
        action: "settlement.statement.send",
        entityType: "Settlement",
        entityId: settlementId,
        changes: { channel },
        route: "/api/settlements/statement",
      }, tx);
    });
    return true;
  } catch (error) {
    if (isUniqueViolation(error)) return true;
    captureError(error, { scope: "statement-delivery.record", extra: { orgId, settlementId, channel } });
    return false;
  }
}
