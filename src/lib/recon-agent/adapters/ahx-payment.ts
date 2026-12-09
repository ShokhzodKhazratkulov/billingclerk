/**
 * REC-1 adapter — Auto Hauler Exchange "Scheduled Payment Notification" (billing audit 2026-09-10).
 *
 * AHX emails accounting@autohaulerx.com, subject "AHX Load #129668 - Scheduled Payment
 * Notification", and pays by transfer ("Transfer Auto Hauler Exchange ; \"AHXM104374\""). Body
 * (both notices in the mailbox, 2026-06-19 and 2026-08-17):
 *
 *   You received a payment!
 *   Load *#129668*
 *   Manifest *#AHXM104374*
 *   *Company:* JKX Logistics LLC *Payment Method:* ACH *Payment Due Date:* 08/19/2026
 *   Billing Information Subtotal: $500     *Total:* $475
 *
 * AHX deducts its fee: Subtotal is the load's rate, Total is what is PAID. The draft carries the
 * paid Total (money that actually moves — never the Subtotal) and records the fee in rawExtract.
 * The manifest id is the one token the bank prints, so it rides along for the cash join.
 *
 * Gate: the "You received a payment!" headline AND a Load #id AND a Total — a load-offer or
 * dispatch email from AHX carries a Load # but never the payment headline.
 */
import type { ReconAdapter, EvidenceDraft } from "@/lib/recon-agent/adapters/types";
import { AMOUNT_TOKEN, adapterTag, parseAmountAtBoundary, parseDateAtBoundary } from "@/lib/recon-agent/adapters/types";

const NAME = "ahx-payment";
const PAYER_LABEL = "Auto Hauler Exchange";

const HEADLINE_RE = /You\s+received\s+a\s+payment!/i;
const LOAD_RE = /Load\s*\*?\s*#\s*(\d{4,})/i;
const MANIFEST_RE = /Manifest\s*\*?\s*#\s*([A-Z0-9]{5,})/i;
/** The PAID total. The lookbehind is load-bearing: "Subtotal: $500" also contains "total:",
 *  and without it the rate (not the payment) was read — caught by the golden corpus replaying
 *  the real notice ($500 vs the $475 actually paid). */
const TOTAL_RE = new RegExp(String.raw`(?<![A-Za-z])\*?Total:\*?\s*\$\s*(${AMOUNT_TOKEN})`, "i");
const SUBTOTAL_RE = new RegExp(String.raw`Subtotal:\s*\$\s*(${AMOUNT_TOKEN})`, "i");
const DUE_RE = /Payment\s+Due\s+Date:\*?\s*(\d{1,2}\/\d{1,2}\/\d{4})/i;

function parse(text: string): EvidenceDraft[] {
  if (typeof text !== "string" || !HEADLINE_RE.test(text)) return [];
  const load = LOAD_RE.exec(text)?.[1];
  const totalRaw = TOTAL_RE.exec(text)?.[1];
  if (!load || !totalRaw) return [];
  const { cents, reject } = parseAmountAtBoundary(totalRaw);
  if (reject || cents === null) return [];
  const sub = parseAmountAtBoundary(SUBTOTAL_RE.exec(text)?.[1]);
  const subtotalCents = sub.reject ? null : sub.cents;
  return [
    {
      payerLabel: PAYER_LABEL,
      claimedRef: load,
      amountCents: cents,
      evidenceDate: parseDateAtBoundary(DUE_RE.exec(text)?.[1] ?? null),
      parsedBy: adapterTag(NAME),
      rawExtract: {
        load,
        manifest: MANIFEST_RE.exec(text)?.[1] ?? null,
        subtotalCents,
        // The platform fee AHX kept — the gap between the load rate and the money paid.
        feeCents: subtotalCents !== null && subtotalCents >= cents ? subtotalCents - cents : null,
        statedTotalCents: cents,
      },
    },
  ];
}

export const ahxPaymentAdapter: ReconAdapter = { name: NAME, parse };
