/**
 * REC-1 adapter — Cox / Manheim / Ready "Payment Remittance Advice" (audit 2026-08-03).
 *
 * Distinct from cox-csv: this advice has NO attachment. Cox mails it from
 * Manheim_Financials_WF@coxautoinc.com with the whole remittance in the BODY as a
 * label/value block followed by a "Remittance Detail" table — one row per settled invoice:
 *
 *   *Payment Amount*   1,240.00
 *   *Remittance Detail*
 *   *Invoice Number* *Invoice Date* *Invoice Amount* *Currency* *Amount Withheld* … *Amount Paid* *Invoice Description*
 *     10631010287   Jul 31, 2026   500.00   USD    .00   500.00   1FMSK8DH9MGC20974:From BAY VILLAGE OH 44
 *     10632498732   Jul 31, 2026   340.00   USD    .00   340.00   1FT8W2BT3SED49437:From CARROLLTON OH 446
 *
 * WHY THIS EXISTS — the defect it closes: these advices ARE collected (coxautoinc.com is
 * allowlisted) but no adapter recognized the body shape, so the free-text adapter claimed them
 * and read the VIN as the reference and the header's payment TOTAL as the amount. Across the
 * audited window that produced 286 extracted lines that matched nothing, while 17 Ready
 * Logistics invoices ($7,084) that Cox's own advices say were paid stayed open.
 *
 * The join key is COX'S INVOICE NUMBER ("10631010287") — which is our load number for these
 * loads. The VIN is captured too (a second match signal downstream), and the row's own
 * "Amount Paid" is the amount, never the batch total.
 *
 * CROSS-FOOT: the advice's printed "Payment Amount" rides on every draft as
 * rawExtract.statedTotalCents, so the PR-3 line-sum guard (line-sum.ts) can catch a
 * mis-mapped column set — rows that do not sum to the printed total are marked unverified and
 * match.ts caps them at 'ambiguous' rather than auto-booking.
 *
 * payerLabel = "Manheim" (the cox-csv convention); the exact broker is confirmed downstream by
 * signal 2 via the Cox payer family (COXAUTOMOTIVE/COX/READYLOGISTICS/MANHEIM).
 */
import type { ReconAdapter, EvidenceDraft } from "@/lib/recon-agent/adapters/types";
import { adapterTag, parseAmountAtBoundary, parseDateAtBoundary } from "@/lib/recon-agent/adapters/types";

const NAME = "cox-remittance-advice";
const PAYER_LABEL = "Manheim";

/** The document signature. Both tokens must be present: the headline names the document and
 *  "Remittance Detail" guarantees the row table we are about to read actually exists. */
const HEADLINE_RE = /Payment\s+Remittance\s+Advice/i;
const DETAIL_RE = /Remittance\s+Detail/i;

/**
 * ONE remittance-detail row. The body arrives as label/value blocks separated by blank lines,
 * so the parse runs over WHITESPACE-FLATTENED text rather than lines:
 *   <invoice#> <Mon D, YYYY> <invoice amt> <CUR> <withheld> <amount paid> [<VIN>:...]
 * "Amount Withheld" prints as a bare ".00" (no leading digit) and the DISCOUNT column may be
 * absent entirely, so the withheld cell is matched permissively while AMOUNT PAID — the value
 * we actually book — is required to be a full money token.
 */
const ROW_RE =
  /(\d{9,14})\s+([A-Z][a-z]{2}\s+\d{1,2},\s*\d{4})\s+([\d,]+\.\d{2})\s+([A-Z]{3})\s+([\d,]*\.\d{2})\s+([\d,]+\.\d{2})\s*([A-HJ-NPR-Z0-9]{17})?/g;
/** The advice-level total (the cross-foot target). */
const PAYMENT_AMOUNT_RE = /\*?Payment\s+Amount\*?\s*\$?\s*([\d,]+\.\d{2})/i;

/** Month-name → number. Cox prints "Jul 31, 2026", a shape parseDateAtBoundary does not take
 *  (it handles ISO and M/D/Y only), so the month name is resolved here and the date handed on
 *  as ISO. Table-driven rather than Date-parsed: `new Date("Jul 31, 2026")` is locale- and
 *  timezone-sensitive and can land on the previous day. */
const MONTHS: Record<string, string> = {
  jan: "01", feb: "02", mar: "03", apr: "04", may: "05", jun: "06",
  jul: "07", aug: "08", sep: "09", oct: "10", nov: "11", dec: "12",
};

/** "Jul 31, 2026" → "2026-07-31", then through the shared boundary for calendar validation. */
function coxDateToIso(raw: string): string | null {
  const m = /^([A-Za-z]{3})[a-z]*\s+(\d{1,2}),\s*(\d{4})$/.exec(raw.trim());
  if (!m) return null;
  const month = MONTHS[m[1].toLowerCase()];
  if (!month) return null;
  return `${m[3]}-${month}-${m[2].padStart(2, "0")}`;
}

function parse(text: string): EvidenceDraft[] {
  if (typeof text !== "string" || text.trim() === "") return [];
  if (!HEADLINE_RE.test(text) || !DETAIL_RE.test(text)) return [];

  const flat = text.replace(/\s+/g, " ");
  const totalMatch = PAYMENT_AMOUNT_RE.exec(flat);
  const statedTotal = totalMatch ? parseAmountAtBoundary(totalMatch[1]).cents : null;

  const drafts: EvidenceDraft[] = [];
  for (const m of flat.matchAll(ROW_RE)) {
    const [, invoiceNumber, invoiceDate, invoiceAmount, currency, withheld, amountPaid, vin] = m;
    const { cents, reject } = parseAmountAtBoundary(amountPaid);
    if (reject || cents === null) continue;
    drafts.push({
      payerLabel: PAYER_LABEL,
      claimedRef: invoiceNumber,
      amountCents: cents,
      evidenceDate: parseDateAtBoundary(coxDateToIso(invoiceDate)),
      parsedBy: adapterTag(NAME),
      rawExtract: {
        row: m[0].trim(),
        invoiceNumber,
        invoiceDate,
        invoiceAmount,
        currency,
        withheld,
        amountPaid,
        ...(vin ? { vin } : {}),
        ...(statedTotal !== null ? { statedTotalCents: statedTotal } : {}),
      },
    });
  }
  return drafts;
}

export const coxRemittanceAdviceAdapter: ReconAdapter = { name: NAME, parse };
