/**
 * Invoice auto-email (Phase 1a delivery gap) — the step that finally lets an
 * invoice LEAVE the building. Given an org + a freshly-invoiced load, it renders
 * the invoice PDF and emails it to the broker. Called best-effort from
 * createInvoice (invoice.ts) on the created:true winner ONLY, so a race/re-tap
 * can never double-email.
 *
 * THE SECURITY GATE (defect class C-2, enforced SERVER-SIDE here, not just drawn):
 * a broker email seeded off a rate-con by OCR (emailSource === "parsed") is
 * UNVERIFIED — a hostile rate-con could seed a first-sight broker's email with an
 * attacker's address. Such an email is NEVER an auto-send recipient until an owner
 * confirms it in the Contact Book (which restamps it "manual"). null/"manual" =
 * trusted (human-entered). This skip is enforced in code below, before any send.
 *
 * SERVER-ONLY: pulls in db/with-org (via invoice-read) + the PDF renderer. Never
 * import from a client bundle (defect class C-8).
 *
 * NEVER THROWS: every failure path returns false (wrapped + captureError on the
 * unexpected). sendEmail itself already never throws. The caller wires this so a
 * mail failure can never break invoice creation.
 */
import "server-only";
import { readInvoiceForLoad } from "@/lib/invoice-read";
import { renderInvoicePdf } from "@/lib/pdf/invoice-pdf";
import { sendEmail } from "@/lib/email";
import { invoiceEmailEnabled } from "@/lib/delivery-prefs";
import { buildInvoiceEmailContent, type InvoiceEmailPreviewResponse } from "@/lib/invoice-email-shared";
import { captureError } from "@/lib/observe";

/** One structured skip line, so a not-sent invoice is never silently invisible —
 *  the reason is greppable (opted_out / no_email / email_unverified / no_invoice). */
function skip(reason: string, orgId: string, loadId: string): false {
  console.log(`[invoice-email] skipped: reason=${reason} orgId=${orgId} loadId=${loadId}`);
  return false;
}

/**
 * Email the invoice PDF for `loadId` to the broker. Returns true only when a send
 * was actually dispatched (sendEmail returned true); false on any skip/failure.
 */
export async function sendInvoiceEmail(orgId: string, loadId: string): Promise<boolean> {
  return (await sendInvoiceEmailWithIdentity(orgId, loadId)).sent;
}

export interface InvoiceEmailDeliveryResult {
  sent: boolean;
  invoiceNumber: string | null;
  /**
   * True once transport was invoked. sent=false with attempted=false is a
   * DEFINITIVE non-send (a preflight skip — nothing left the building), so an
   * idempotency claim taken for it is safe to release. sent=false with
   * attempted=true is AMBIGUOUS (the provider may have delivered despite the
   * error) and must stay claimed to keep a retry from double-billing a broker.
   */
  attempted: boolean;
}

/** Manual resend callers use the identity from the same read that rendered the PDF. */
export async function sendInvoiceEmailWithIdentity(
  orgId: string,
  loadId: string
): Promise<InvoiceEmailDeliveryResult> {
  let attempted = false;
  try {
    // Org toggle — absent = ON. Off means the org opted out of invoice auto-email.
    if (!(await invoiceEmailEnabled(orgId))) return { sent: skip("opted_out", orgId, loadId), invoiceNumber: null, attempted };

    // ONE shared org-scoped read (readInvoiceForLoad) — the SAME read the web
    // document route uses, so what we email always matches what the screen shows.
    const read = await readInvoiceForLoad(orgId, loadId);
    if (read.status !== "ok") return { sent: skip("no_invoice", orgId, loadId), invoiceNumber: null, attempted }; // not_found / not_billed

    // No broker email on file → nothing to send to.
    const to = read.recipientEmail?.trim();
    if (!to) return { sent: skip("no_email", orgId, loadId), invoiceNumber: read.invoiceNumber, attempted };

    // ── THE SECURITY GATE ── an OCR-seeded (parsed) email is unverified and must
    // NEVER be an auto-send recipient. Only null/"manual" (human-entered) passes.
    if (read.recipientSource === "parsed") {
      return { sent: skip("email_unverified", orgId, loadId), invoiceNumber: read.invoiceNumber, attempted };
    }

    const { vm } = read;
    const pdf = await renderInvoicePdf(vm);

    // Subject/body/attachment name come from the SHARED builder — the same one
    // the review-dialog preview endpoint renders, so what a human approved is
    // byte-identical to what leaves the building.
    const { subject, body, html, attachmentName } = buildInvoiceEmailContent(vm);

    attempted = true;
    const delivery = await sendEmail(to, subject, body, {
      orgId,
      html,
      attachments: [{ filename: attachmentName, content: pdf }],
    });
    return { sent: delivery.ok, invoiceNumber: read.invoiceNumber, attempted: delivery.attempted };
  } catch (e) {
    // Anything unexpected (a rejected withOrg read, a renderer crash) — capture,
    // never propagate. Invoice creation must not break on a mail-path failure.
    // `attempted` stays honest here: a renderer crash never reached transport,
    // while a sendEmail throw did — the flag was flipped just before the call.
    captureError(e, { scope: "invoice-email.send", extra: { orgId, loadId } });
    return { sent: false, invoiceNumber: null, attempted };
  }
}

export type InvoiceEmailPreviewResult =
  | ({ status: "ok" } & InvoiceEmailPreviewResponse)
  | { status: "not_found" }
  | { status: "not_billed" }
  | { status: "no_email" }
  | { status: "unverified_email" }
  | { status: "opted_out" };

/**
 * What sendInvoiceEmailWithIdentity WOULD send, without sending — backs the
 * review dialog so a human approves the exact recipient/subject/body first.
 * Runs the SAME gates in the SAME order as the sender (org toggle → invoice
 * read → recipient present → provenance), so a load that previews OK cannot be
 * refused at send time for a reason the preview hid (a TOCTOU change between
 * preview and send is still re-checked by the sender itself).
 */
export async function readInvoiceEmailPreview(
  orgId: string,
  loadId: string
): Promise<InvoiceEmailPreviewResult> {
  if (!(await invoiceEmailEnabled(orgId))) return { status: "opted_out" };
  const read = await readInvoiceForLoad(orgId, loadId);
  if (read.status !== "ok") {
    return { status: read.status === "not_found" ? "not_found" : "not_billed" };
  }
  const to = read.recipientEmail?.trim();
  if (!to) return { status: "no_email" };
  if (read.recipientSource === "parsed") return { status: "unverified_email" };
  const content = buildInvoiceEmailContent(read.vm);
  return { status: "ok", to, ...content, invoiceNumber: read.invoiceNumber };
}
