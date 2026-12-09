/**
 * Statement auto-email (Phase 1a delivery gap) — the step that finally lets a
 * FINALIZED settlement statement LEAVE the building. Given an org + a settlement
 * that just transitioned Draft → Finalized, it renders the statement PDF and
 * emails it to the driver. Called best-effort from the settlements PATCH finalize
 * branch ONLY (the state machine allows exactly ONE Draft→Finalized transition per
 * settlement — a concurrent finalize 409s the loser), so it fires at most once.
 *
 * NO PROVENANCE GATE (unlike invoice-email.ts's C-2 security gate): the invoice
 * path rejects an OCR-seeded (emailSource==="parsed") broker email as unverified,
 * because a hostile rate-con can seed a first-sight broker's email. Driver.email
 * has NO such attack surface — drivers are owner-created in the web app via the
 * role-gated /api/drivers form (validated z.string().email()); there is NO OCR/
 * parse path that writes Driver.email (the document parser extracts driverPay, a
 * money amount, never an address). So Driver.email is always human-entered and
 * carries no emailSource column to gate on. If an OCR path into Driver.email is
 * ever added, this comment is the flag to add a gate here mirroring invoice-email.
 *
 * SERVER-ONLY: pulls in db/with-org (via statement-read) + the PDF renderer. Never
 * import from a client bundle (defect class C-8).
 *
 * NEVER THROWS: every failure path returns false (wrapped + captureError on the
 * unexpected). sendEmail itself already never throws. The caller wires this so a
 * mail failure can never break the finalize response.
 */
import "server-only";
import { isStatementDeliverable, readStatementForSettlement } from "@/lib/statement-read";
import { renderStatementPdf } from "@/lib/pdf/statement-pdf";
import { sendEmail } from "@/lib/email";
import { statementEmailEnabled } from "@/lib/delivery-prefs";
import { buildStatementEmailContent } from "@/lib/statement-email-content";
import { captureError } from "@/lib/observe";
import {
  claimAutomaticStatementDelivery,
  recordStatementDeliveryFailure,
  recordStatementDeliverySuccess,
} from "@/lib/statement-resend";

/** One structured skip line, so a not-sent statement is never silently invisible —
 *  the reason is greppable (opted_out / no_statement / no_email). */
function skip(reason: string, orgId: string, settlementId: string): false {
  console.log(`[statement-email] skipped: reason=${reason} orgId=${orgId} settlementId=${settlementId}`);
  return false;
}

/**
 * Email the statement PDF for `settlementId` to the driver. Returns true only when
 * a send was actually dispatched (sendEmail returned true); false on any
 * skip/failure.
 */
export interface SendStatementEmailOptions {
  /** An explicit operator resend bypasses only the AUTO-email preference. All
   * recipient, lifecycle, rendering, and mail-delivery checks still apply. */
  manual?: boolean;
  /** Internal delivery boundary. Called after all DB/render preflight succeeds,
   * immediately before transport, so an attempt row never strands on a known
   * pre-transport failure. Returning false suppresses the send. */
  beforeTransport?: () => Promise<boolean>;
}

export interface StatementEmailDeliveryResult {
  sent: boolean;
  attempted: boolean;
  ambiguous: boolean;
}

const NOT_SENT: StatementEmailDeliveryResult = {
  sent: false,
  attempted: false,
  ambiguous: false,
};

export async function sendStatementEmailWithOutcome(
  orgId: string,
  settlementId: string,
  options: SendStatementEmailOptions = {}
): Promise<StatementEmailDeliveryResult> {
  let transportStarted = false;
  try {
    // Org toggle — absent = ON. Off means the org opted out of statement auto-email.
    if (!options.manual && !(await statementEmailEnabled(orgId))) {
      skip("opted_out", orgId, settlementId);
      return NOT_SENT;
    }

    // ONE shared org-scoped read (readStatementForSettlement) — the SAME read the
    // web statement route uses, so what we email always matches what the screen shows.
    const read = await readStatementForSettlement(orgId, settlementId);
    if (read.status !== "ok") {
      skip("no_statement", orgId, settlementId);
      return NOT_SENT;
    }

    // C-2: history-page links are UX only. A crafted request must never send a
    // Draft or a Voided statement; only immutable statements of record leave.
    if (!isStatementDeliverable(read.settlementStatus)) {
      skip("not_deliverable", orgId, settlementId);
      return NOT_SENT;
    }

    // No driver email on file → nothing to send to.
    const to = read.driverEmail?.trim();
    if (!to) {
      skip("no_email", orgId, settlementId);
      return NOT_SENT;
    }

    const { vm } = read;
    const pdf = await renderStatementPdf(vm);

    const { subject, body, html } = buildStatementEmailContent(vm);

    // Filename: statement number when assigned, else the settlement id as a
    // stable fallback (a Draft has no number, but finalize assigns one before this
    // fires — the id fallback is belt-and-suspenders).
    const filename = `${vm.meta.statementNumber ?? settlementId}.pdf`;

    if (options.beforeTransport && !(await options.beforeTransport())) {
      return NOT_SENT;
    }
    transportStarted = true;
    const delivery = await sendEmail(to, subject, body, {
      orgId,
      html,
      attachments: [{ filename, content: pdf }],
    });
    return {
      sent: delivery.ok,
      attempted: delivery.attempted,
      ambiguous: delivery.ambiguous,
    };
  } catch (e) {
    // Anything unexpected (a rejected withOrg read, a renderer crash) — capture,
    // never propagate. Finalizing a settlement must not break on a mail-path failure.
    captureError(e, { scope: "statement-email.send", extra: { orgId, settlementId } });
    return {
      sent: false,
      attempted: transportStarted,
      ambiguous: transportStarted,
    };
  }
}

export async function sendStatementEmail(
  orgId: string,
  settlementId: string,
  options: SendStatementEmailOptions = {}
): Promise<boolean> {
  if (!options.manual) {
    return sendAutomaticStatementEmail(orgId, settlementId);
  }
  return (await sendStatementEmailWithOutcome(orgId, settlementId, options)).sent;
}

/**
 * Automatic Finalize delivery uses the same durable attempt state machine as a
 * manual resend. The claim is taken immediately before transport; provider
 * success is not reported as recorded unless the success receipt + critical
 * audit commit. An Unknown attempt remains unmatched and blocks duplication.
 */
export async function sendAutomaticStatementEmail(
  orgId: string,
  settlementId: string
): Promise<boolean> {
  const requestId = "auto-finalize";
  let claimed = false;
  const delivery = await sendStatementEmailWithOutcome(orgId, settlementId, {
    beforeTransport: async () => {
      claimed = await claimAutomaticStatementDelivery(orgId, settlementId, requestId);
      return claimed;
    },
  });
  if (!claimed) return false;
  if (delivery.sent) {
    return recordStatementDeliverySuccess(orgId, settlementId, requestId, "email");
  }
  if (!delivery.ambiguous) {
    const failureRecorded = await recordStatementDeliveryFailure(
      orgId,
      settlementId,
      requestId
    );
    if (!failureRecorded) {
      captureError(
        new Error("Automatic statement delivery outcome could not be recorded"),
        {
          scope: "statement-email.auto.failure-receipt",
          extra: { orgId, settlementId, requestId },
        }
      );
    }
  }
  return false;
}
