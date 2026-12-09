/**
 * REC-1 adapter dispatch (PURE). Tries the per-payer adapters in order of SPECIFICITY
 * and returns the FIRST non-empty result — the fleet-of-adapters core (L1). Order
 * matters: the structured formats (a CSV with a header, a VENDPYMT table, a
 * label/value voucher) are recognized by shape and tried first; the conservative
 * free-text regex is LAST so it only runs when no structured adapter claimed the
 * paste. When EVERY adapter returns [] the caller falls to the OpenRouter Gemini fallback
 * (llm-extract.ts) — the deterministic adapters are always preferred (cheaper, no
 * spend, no hallucination), the LLM is the safety net for an unseen format.
 */
import type { EvidenceDraft } from "@/lib/recon-agent/adapters/types";
import { coxCsvAdapter } from "@/lib/recon-agent/adapters/cox-csv";
import { synginVendpymtAdapter } from "@/lib/recon-agent/adapters/syngin-vendpymt";
import { coxRemittanceAdviceAdapter } from "@/lib/recon-agent/adapters/cox-remittance-advice";
import { palRemittanceAdviceAdapter } from "@/lib/recon-agent/adapters/pal-remittance-advice";
import { superpayNoticeAdapter } from "@/lib/recon-agent/adapters/superpay-notice";
import { carsarrivePaymentAdapter } from "@/lib/recon-agent/adapters/carsarrive-payment";
import { htmlVoucherAdapter } from "@/lib/recon-agent/adapters/html-voucher";
import { acvVoucherAdapter } from "@/lib/recon-agent/adapters/acv-voucher";
import { acertusConfirmationAdapter } from "@/lib/recon-agent/adapters/acertus-confirmation";
import { montwayReplyAdapter } from "@/lib/recon-agent/adapters/montway-reply";
import { acertusVoucherAdapter } from "@/lib/recon-agent/adapters/acertus-voucher";
import { carpoolRemittanceAdapter } from "@/lib/recon-agent/adapters/carpool-remittance";
import { ahxPaymentAdapter } from "@/lib/recon-agent/adapters/ahx-payment";
import { relayPaymentAdapter } from "@/lib/recon-agent/adapters/relay-payment";
import { epaymanagerCsvAdapter } from "@/lib/recon-agent/adapters/epaymanager-csv";
import { freeTextAdapter } from "@/lib/recon-agent/adapters/free-text";

/** The adapters, MOST-SPECIFIC FIRST. The subject-anchored payer confirmations
 *  (acertus-confirmation, montway-reply) are VERY specific (an exact subject shape) and go
 *  before the conservative free-text regex. free-text is last (least specific). */
export const RECON_ADAPTERS = [
  coxCsvAdapter,
  // The Cox body-borne advice (no attachment) — anchored on its own headline + detail table,
  // so it claims the shape before free-text can mis-read the VIN as the ref and the batch
  // total as the amount (audit 2026-08-03).
  coxRemittanceAdviceAdapter,
  // PAL/Preowned's bare-amount advice table — anchored on its own headline + column header
  // (audit 2026-08-03).
  palRemittanceAdviceAdapter,
  // Super Dispatch's SuperPay notice — one sentence carrying amount + payer + OUR load id.
  // Very specific signature, so it sits with the other payer-anchored adapters (2026-08-03).
  superpayNoticeAdapter,
  // CarsArrive's direct-deposit notice — bare (non-$) row amounts, so the $-anchored adapters
  // all skipped it and 159 collected payment emails yielded nothing (2026-08-03).
  carsarrivePaymentAdapter,
  synginVendpymtAdapter,
  htmlVoucherAdapter,
  // The bill-line-table voucher (ACV/Metrogistics) sits after the label/value voucher —
  // both are voucher shapes but this one anchors on the "Bill #<id>" token, killing the
  // wrong-field header-Reference-Number miss (prod 2026-07-11, owner-caught 3×).
  acvVoucherAdapter,
  // ACERTUS/Metrogistics NetSuite voucher — the "Description Order ID Load ID Due Date …" table
  // no other adapter reads (27 vouchers, zero rows, until the 2026-09-10 billing audit).
  acertusVoucherAdapter,
  // Carpool / AHX / Relay / ePayManager — four payer notices the full-mailbox census found
  // unread (2026-09-10). Each is gated on its own headline or header, never on a generic table.
  carpoolRemittanceAdapter,
  ahxPaymentAdapter,
  relayPaymentAdapter,
  epaymanagerCsvAdapter,
  acertusConfirmationAdapter,
  montwayReplyAdapter,
  freeTextAdapter,
] as const;

/**
 * Dispatch pasted text to the first adapter that recognizes it. Returns that
 * adapter's drafts (tagged parsedBy "adapter:<name>"), or [] when NONE match — the
 * signal for the caller to try the LLM fallback. Never throws (each adapter's
 * parse is total).
 */
export function dispatchAdapters(text: string): EvidenceDraft[] {
  for (const adapter of RECON_ADAPTERS) {
    const rows = adapter.parse(text);
    if (rows.length > 0) return rows;
  }
  return [];
}
