import "server-only";

/**
 * Report email delivery (P5 #31) — claim → send → success ledger, the same
 * idempotency spine as the invoice manual resend (invoice-resend.ts), scoped
 * to reports. The content comes from buildReportEmailContent — the SAME pure
 * builder the review dialog rendered, so approved == sent.
 *
 * Claim key is USER-scoped (`${userId}:${requestId}`) — one user can never
 * consume another's idempotency key (P4 law). Claim release follows the SAME
 * attempted-distinction as the invoice resend (gatekeep H1): a DEFINITIVE
 * non-send (attempted=false — no bytes left the process) releases the claim
 * so the requestId stays retry-safe; an AMBIGUOUS failure (attempted=true —
 * a timeout may still have delivered) KEEPS it, so a replayed identical
 * request (proxy/browser re-POST of the same body) can't fan out duplicate
 * copies of the org's book to an external mailbox.
 */
import { sendEmail } from "@/lib/email";
import { logAction } from "@/lib/audit";
import { captureError } from "@/lib/observe";
import { isUniqueViolation } from "@/lib/prisma-errors";
import type { OrgSession } from "@/lib/require-auth";
import { withOrg } from "@/lib/with-org";
import { buildReportEmailContent, type ReportEmailVm } from "@/lib/report-email-shared";

const CLAIM_KIND = "report-email-send";
const SUCCESS_KIND = "report-email-sent";

function claimKey(userId: string, requestId: string): string {
  return `${userId}:${requestId}`;
}

export type ReportEmailDelivery =
  | { status: "sent" }
  | { status: "duplicate" }
  /** Definitive non-send — nothing left the process; claim released, retry-safe. */
  | { status: "send_failed" }
  /** Ambiguous transport failure — may have delivered; claim KEPT. */
  | { status: "send_unconfirmed" };

export async function sendReportEmail(
  actor: OrgSession,
  args: {
    to: string;
    vm: ReportEmailVm;
    csv: string;
    requestId: string;
  }
): Promise<ReportEmailDelivery> {
  const { orgId, userId } = actor;
  const key = claimKey(userId, args.requestId);

  // Claim FIRST — a re-fired request (double-click that beat the in-flight
  // guard, retried fetch) collapses to one send.
  try {
    await withOrg(orgId, (tx) =>
      tx.notificationLog.create({ data: { orgId, kind: CLAIM_KIND, dedupeKey: key } })
    );
  } catch (error) {
    if (isUniqueViolation(error)) return { status: "duplicate" };
    throw error;
  }

  const content = buildReportEmailContent(args.vm);
  const result = await sendEmail(args.to, content.subject, content.body, {
    orgId,
    html: content.html,
    attachments: [{ filename: content.attachmentName, content: Buffer.from(args.csv, "utf8") }],
  });

  if (!result.ok) {
    if (result.attempted) {
      // Ambiguous: transport started, Resend may have delivered. The claim
      // STAYS — a replay of this exact request collapses to duplicate.
      return { status: "send_unconfirmed" };
    }
    // Definitive non-send (no transport): release so the requestId stays
    // retry-safe once the preflight problem is fixed. Best-effort — a failed
    // delete just leaves the claim, which is the fail-safe direction.
    try {
      await withOrg(orgId, (tx) =>
        tx.notificationLog.deleteMany({ where: { orgId, kind: CLAIM_KIND, dedupeKey: key } })
      );
    } catch (error) {
      captureError(error, { scope: "report-email.release", extra: { orgId } });
    }
    return { status: "send_failed" };
  }

  // Success ledger + audit trail (who emailed which report where). Best-effort:
  // a ledger failure must not flip a successful send into a client error.
  try {
    await withOrg(orgId, async (tx) => {
      await tx.notificationLog.create({
        data: { orgId, kind: SUCCESS_KIND, dedupeKey: key },
      });
      await logAction(actor, {
        action: "report.email",
        entityType: "Org",
        entityId: orgId,
        changes: { to: args.to, reportTitle: args.vm.reportTitle, mode: args.vm.mode },
        route: "/api/reports/email",
      }, tx);
    });
  } catch (error) {
    if (!isUniqueViolation(error)) {
      captureError(error, { scope: "report-email.record", extra: { orgId } });
    }
  }

  return { status: "sent" };
}
