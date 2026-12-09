/**
 * REC-1 adapter — PAL / Preowned Auto Logistics "Remittance Advice" (audit 2026-08-03).
 *
 * PAL settles a batch of invoices with one ACH and emails a PDF named
 * "Remittance Advice for <carrier>.pdf" from accounting@palmoves.com. The PDF's text layer:
 *
 *   REMITTANCE ADVICE Document Type Document No. Document Date Amount Due Discount Taken Amount Paid
 *   Invoice 712911 July 2, 2026    800.00 0.00   800.00
 *   Invoice 711538 June 22, 2026   500.00 0.00   500.00
 *   …
 *   Deposit Amount: 4,687.00  …  Remittance Advice Number: ACH20257805  Amount Paid: 4,687.00
 *
 * Each row names ONE of our invoices (Document No. is our load number) and the amount PAID
 * against it. Amounts are BARE (no "$"), and the row order is Amount Due / Discount Taken /
 * Amount Paid — so the booked figure is the LAST money token on the row, never the first.
 *
 * WHY THIS EXISTS: PAL's advice was invisible end to end. palmoves.com is not an allowlisted
 * payer, and the subject ("Preowned Auto Logistics - JKX LOGISTICS LLC") carries no payment
 * word, so the email never even reached extraction — while eight invoices ($4,687, six of them
 * already Overdue and in dunning) had been paid on 2026-07-23. The gate now treats a
 * remittance-NAMED ATTACHMENT as payment intent, which admits this email, and this adapter
 * reads the table.
 *
 * CROSS-FOOT: the advice's "Deposit Amount" / "Amount Paid" total rides on every draft as
 * rawExtract.statedTotalCents, so the PR-3 line-sum guard cross-foots the table and a
 * mis-mapped column can never auto-book.
 *
 * payerLabel = "Preowned Auto Logistics" — the PAL/PREOWNED family alias resolves it to any of
 * the three customer records this broker is carried under.
 */
import type { ReconAdapter, EvidenceDraft } from "@/lib/recon-agent/adapters/types";
import { adapterTag, parseAmountAtBoundary, parseDateAtBoundary } from "@/lib/recon-agent/adapters/types";

const NAME = "pal-remittance-advice";
const PAYER_LABEL = "Preowned Auto Logistics";

/** The document signature. Both are required: the headline names the document, and the column
 *  header guarantees the row table this adapter is about to read actually exists. */
const HEADLINE_RE = /REMITTANCE\s+ADVICE/i;
const COLUMNS_RE = /Document\s+No\.?.*Amount\s+Paid/i;

/**
 * ONE advice row: "Invoice 712911 July 2, 2026 800.00 0.00 800.00".
 * The document number is our load number. Amounts are BARE (PAL prints no currency symbol),
 * and there may be 2 or 3 of them (Discount Taken is sometimes absent), so the parse takes the
 * LAST — Amount Paid — and never assumes a column count.
 */
const ROW_RE =
  /\b(?:Invoice|Bill|Credit)\s+([A-Za-z0-9-]{4,})\s+([A-Z][a-z]+\s+\d{1,2},\s*\d{4})\s+((?:[\d,]+\.\d{2}\s+){1,3}[\d,]+\.\d{2})/g;
/** Every money token inside a row's trailing amount block. */
const ROW_AMOUNT_RE = /([\d,]+\.\d{2})/g;
/** The advice total — "Deposit Amount: 4,687.00" or "Amount Paid: 4,687.00". */
const TOTAL_RE = /(?:Deposit\s+Amount|Amount\s+Paid)\s*:?\s*\$?\s*([\d,]+\.\d{2})/i;
/** The advice's own reference ("Remittance Advice Number: ACH20257805") — audit metadata. */
const ADVICE_NO_RE = /Remittance\s+Advice\s+Number\s*:?\s*([A-Za-z0-9-]+)/i;

/** Month name → number, so "July 2, 2026" resolves without locale/timezone-sensitive Date
 *  parsing (parseDateAtBoundary takes ISO and M/D/Y only). */
const MONTHS: Record<string, string> = {
  january: "01", february: "02", march: "03", april: "04", may: "05", june: "06",
  july: "07", august: "08", september: "09", october: "10", november: "11", december: "12",
};

function longDateToIso(raw: string): string | null {
  const m = /^([A-Za-z]+)\s+(\d{1,2}),\s*(\d{4})$/.exec(raw.trim());
  if (!m) return null;
  const month = MONTHS[m[1].toLowerCase()];
  if (!month) return null;
  return `${m[3]}-${month}-${m[2].padStart(2, "0")}`;
}

function parse(text: string): EvidenceDraft[] {
  if (typeof text !== "string" || text.trim() === "") return [];
  if (!HEADLINE_RE.test(text) || !COLUMNS_RE.test(text)) return [];

  const flat = text.replace(/\s+/g, " ");
  const totalRaw = TOTAL_RE.exec(flat)?.[1] ?? null;
  const statedTotal = totalRaw ? parseAmountAtBoundary(totalRaw).cents : null;
  const adviceNo = ADVICE_NO_RE.exec(flat)?.[1] ?? null;

  const drafts: EvidenceDraft[] = [];
  for (const m of flat.matchAll(ROW_RE)) {
    const [, ref, dateRaw, amountBlock] = m;
    const amounts = [...amountBlock.matchAll(ROW_AMOUNT_RE)].map((a) => a[1]);
    if (amounts.length === 0) continue;
    const { cents, reject } = parseAmountAtBoundary(amounts[amounts.length - 1]);
    if (reject || cents === null) continue;
    drafts.push({
      payerLabel: PAYER_LABEL,
      claimedRef: ref,
      amountCents: cents,
      evidenceDate: parseDateAtBoundary(longDateToIso(dateRaw)),
      parsedBy: adapterTag(NAME),
      rawExtract: {
        row: m[0].trim(),
        documentNo: ref,
        documentDate: dateRaw,
        amountColumns: amounts,
        ...(adviceNo ? { adviceNumber: adviceNo } : {}),
        ...(statedTotal !== null ? { statedTotalCents: statedTotal } : {}),
      },
    });
  }
  return drafts;
}

export const palRemittanceAdviceAdapter: ReconAdapter = { name: NAME, parse };
