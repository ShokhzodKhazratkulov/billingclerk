/**
 * REC-1 adapter — Super Dispatch "SuperPay" payment notice (audit 2026-08-03).
 *
 * Many brokers settle through Super Dispatch's SuperPay rather than sending their own
 * remittance. Super Dispatch then emails the carrier ONE notice per payment:
 *
 *   Subject: $500.00 SuperPay from MBA Logistics LLC
 *   You got SuperPaid!
 *   Cha-Ching, JKX LOGISTICS LLC!
 *   You received $500.00 from MBA Logistics LLC for delivering Load ID: 51735
 *
 * That single sentence carries all three match signals — amount, payer, and OUR load id — so
 * it is the cleanest evidence any payer produces. It was also completely invisible: the notice
 * arrives from paperless@superdispatch.com (not an allowlisted payer) carrying
 * List-Unsubscribe, so the hard bulk-mail kill dropped it before extraction, and Super Dispatch
 * serves raw HTML inside a text/plain part, so even when admitted the adapters saw markup. Both
 * are fixed alongside this adapter (the ESP exemption now covers a payment-intent subject that
 * names an amount; extractBlobs converts a markup body).
 *
 * The bank side corroborates: these payments land as "… CO ID:SUPERD CCD" ACH credits.
 *
 * Recognition (returns [] otherwise): the SuperPay/SuperPaid signature AND at least one
 * "received <amount> from <payer> for delivering Load ID: <ref>" sentence. payerLabel is the
 * BROKER named in the sentence — never "Super Dispatch", which is only the rails.
 */
import type { ReconAdapter, EvidenceDraft } from "@/lib/recon-agent/adapters/types";
import { adapterTag, parseAmountAtBoundary } from "@/lib/recon-agent/adapters/types";

const NAME = "superpay-notice";

/** The document signature — the product name, in either the noun or the past-tense form. */
const SIGNATURE_RE = /\bSuperPa(?:y|id)\b/i;

/**
 * The payment sentence. Tolerant of the whitespace/newlines an HTML→text pass leaves behind,
 * and of the payer name running to the "for delivering" clause. The load id may carry letters
 * (e.g. "D15180", "MAAC2461"), so the reference is alphanumeric with dashes.
 */
const PAYMENT_RE =
  /received\s+\$?\s*([\d,]+(?:\.\d{2})?)\s+from\s+([\s\S]{1,80}?)\s+for\s+delivering\s+Load\s*ID\s*:?\s*([A-Za-z0-9-]{3,})/gi;

function parse(text: string): EvidenceDraft[] {
  if (typeof text !== "string" || text.trim() === "") return [];
  if (!SIGNATURE_RE.test(text)) return [];

  const drafts: EvidenceDraft[] = [];
  const seen = new Set<string>();
  for (const m of text.matchAll(PAYMENT_RE)) {
    const [, amountRaw, payerRaw, ref] = m;
    const { cents, reject } = parseAmountAtBoundary(amountRaw);
    if (reject || cents === null) continue;
    const payerLabel = payerRaw.replace(/\s+/g, " ").trim();
    if (!payerLabel) continue;
    // One notice = one payment; a repeated sentence (text + html copy of the same body) must
    // not become two evidence rows.
    const key = `${ref}|${cents}`;
    if (seen.has(key)) continue;
    seen.add(key);
    drafts.push({
      payerLabel,
      claimedRef: ref,
      amountCents: cents,
      // The notice states no payment date; the email's own date is the settlement signal and
      // the caller stamps it. NEVER fabricate one here.
      evidenceDate: null,
      parsedBy: adapterTag(NAME),
      rawExtract: { row: m[0].replace(/\s+/g, " ").trim(), ref, payer: payerLabel, amount: amountRaw, rails: "SuperPay" },
    });
  }
  return drafts;
}

export const superpayNoticeAdapter: ReconAdapter = { name: NAME, parse };
