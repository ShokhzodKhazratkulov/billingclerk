/**
 * Reconciliation agent — pure attachment-shape classifiers, lifted out of
 * `./gmail-message-intake.ts` so `./gmail-review-surface.ts` can use them
 * without importing the intake module back, which would create a runtime cycle.
 *
 * PURE: mailparser types only, no db/with-org/fetch. This module is a plain
 * attachment-shape classifier.
 */
import type { ParsedMail } from "mailparser";
import { PAYMENT_WORD_RE } from "@/lib/recon-agent/noise-classify";

/** True when the mail carries an attachment of one of the given shapes. */
export function hasAttachmentShape(mail: ParsedMail, mimes: string[], exts: string[]): boolean {
  for (const att of mail.attachments ?? []) {
    const mime = (att.contentType ?? "").toLowerCase();
    const name = (att.filename ?? "").toLowerCase();
    if (mimes.includes(mime) || exts.some((e) => name.endsWith(e))) return true;
  }
  return false;
}

/** A CSV attachment — the cox-csv remittance carrier. Payers do NOT attach CSVs to load
 *  offers or ops mail, so CSV presence is a payment-intent signal REGARDLESS of subject
 *  (the counterweight: a Syngin remittance CSV can ride under a "Status Update" subject). */
export function hasCsvAttachment(mail: ParsedMail): boolean {
  return hasAttachmentShape(mail, ["text/csv", "application/csv"], [".csv"]);
}

/** A PDF attachment (any). Kept for hasRemittanceShapedAttachment (the attachment-intent
 *  guard the self-cleanup sweep honors). NOTE (precision-v2): a bare PDF NO LONGER cards on
 *  a non-noise subject — payers attach ratecon/order PDFs to load offers + dispatch/
 *  assignment mail (Syngin assignment ratecons carded every one of them). Only a remit-NAMED
 *  PDF (hasRemitNamedPdf) is a card-bar signal now. */
export function hasPdfAttachment(mail: ParsedMail): boolean {
  return hasAttachmentShape(mail, ["application/pdf"], [".pdf"]);
}

/** A PDF whose FILENAME carries the payment vocabulary (voucher.pdf, VENDPYMT-1234.pdf,
 *  remittance_advice.pdf) — the discriminator that lets a real scanned voucher under an
 *  ops-y subject ("TRANSPORT STATUS") still card while ratecon.pdf/order.pdf on a load
 *  offer stays log-only. */
export function hasRemitNamedPdf(mail: ParsedMail): boolean {
  for (const att of mail.attachments ?? []) {
    const mime = (att.contentType ?? "").toLowerCase();
    const name = (att.filename ?? "").toLowerCase();
    const isPdf = mime === "application/pdf" || name.endsWith(".pdf");
    if (isPdf && PAYMENT_WORD_RE.test(name)) return true;
  }
  return false;
}

/** A remittance-SHAPED attachment (CSV or PDF) — kept for hasPaymentIntent parity. */
export function hasRemittanceShapedAttachment(mail: ParsedMail): boolean {
  return hasCsvAttachment(mail) || hasPdfAttachment(mail);
}
