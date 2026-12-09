/**
 * REC-1 adapter — Carpool Logistics "Remittance Advice" (billing audit 2026-09-10).
 *
 * Carpool pays by ACH ("Carpool Logistic DES:MercuryACH … Loads: 311272") and emails
 * payments@carpoollogistics.com, subject "New payment issued from Carpool Logistics", with a
 * markdown-style table (measured on all 5 in the mailbox, 2026-04-01 → 2026-08-28):
 *
 *   Payment Total:  $1,200.00
 *   | Load        | Delivery Date | VIN(s)        | Amount Paid   |
 *   | :---------- |:------------- |:------------- |:------------- |
 *   |311272|08/25/2026|1FTBF2BA3TED95405|$1,200.00
 *
 * One row = OUR load number · delivery date · VIN (sometimes a partial, "A79108A68133") · the
 * amount paid for that load. The document never states a per-row payment date, so the draft
 * carries the "Submitted Date" (when Carpool issued the ACH). "Payment Total" is stamped as
 * statedTotalCents for the line-sum cross-foot.
 *
 * Gate: the "Remittance Advice" headline AND the Amount Paid column header — a bare pipe table
 * elsewhere in the mailbox can never be read as a Carpool payment.
 */
import type { ReconAdapter, EvidenceDraft } from "@/lib/recon-agent/adapters/types";
import { AMOUNT_TOKEN_CENTS, adapterTag, parseAmountAtBoundary, parseDateAtBoundary } from "@/lib/recon-agent/adapters/types";

const NAME = "carpool-remittance";
const PAYER_LABEL = "Carpool Logistics";

const HEADLINE_RE = /Remittance\s+Advice[\s\S]{0,400}partnering\s+with\s+Carpool/i;
const COLUMNS_RE = /\|\s*Load\s*\|\s*Delivery\s+Date\s*\|\s*VIN\(s\)\s*\|\s*Amount\s+Paid\s*\|/i;
/** |311272|08/25/2026|1FTBF2BA3TED95405|$1,200.00 — load, date, VIN(s), amount. */
const ROW_RE = new RegExp(String.raw`\|\s*([A-Za-z0-9-]{4,})\s*\|\s*(\d{1,2}\/\d{1,2}\/\d{4})\s*\|\s*([A-Za-z0-9 ,]*?)\s*\|\s*\$\s*(${AMOUNT_TOKEN_CENTS})`, "g");
const TOTAL_RE = new RegExp(String.raw`Payment\s+Total:\s*\$\s*(${AMOUNT_TOKEN_CENTS})`, "i");
const SUBMITTED_RE = /Submitted\s+Date:\s*(\d{1,2}\/\d{1,2}\/\d{4})/i;
const TRANSACTION_RE = /Transaction\s+ID:\s*(\d+)/i;

function parse(text: string): EvidenceDraft[] {
  if (typeof text !== "string" || !HEADLINE_RE.test(text) || !COLUMNS_RE.test(text)) return [];
  const total = parseAmountAtBoundary(TOTAL_RE.exec(text)?.[1]);
  const statedTotalCents = total.reject ? null : total.cents;
  const submitted = parseDateAtBoundary(SUBMITTED_RE.exec(text)?.[1] ?? null);
  const transactionId = TRANSACTION_RE.exec(text)?.[1] ?? null;
  const tableAt = text.search(COLUMNS_RE);

  const drafts: EvidenceDraft[] = [];
  for (const m of text.slice(tableAt).matchAll(ROW_RE)) {
    const [row, load, deliveryDate, vins, amountRaw] = m;
    if (/^load$/i.test(load)) continue;
    const { cents, reject } = parseAmountAtBoundary(amountRaw);
    if (reject || cents === null) continue;
    drafts.push({
      payerLabel: PAYER_LABEL,
      claimedRef: load,
      amountCents: cents,
      evidenceDate: submitted,
      parsedBy: adapterTag(NAME),
      rawExtract: {
        row: row.replace(/\s+/g, " ").trim(),
        load,
        deliveryDate,
        vins: vins.trim(),
        transactionId, // Carpool's own payment id — audit metadata, never the match key
        ...(statedTotalCents !== null ? { statedTotalCents } : {}),
      },
    });
  }
  return drafts;
}

export const carpoolRemittanceAdapter: ReconAdapter = { name: NAME, parse };
