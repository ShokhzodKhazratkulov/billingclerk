/**
 * REC-1 adapter — Cox / Manheim / Ready "Supplier Details Letter" (roadmap §3, L1).
 * A CSV-ish remittance: a header line naming columns, then one comma-delimited row
 * per paid load carrying a Payment Number (pay#), the broker order/load id, a VIN,
 * an amount, and a date. Manheim/Ready share this Cox format.
 *
 * Realistic fixture shape (built from the roadmap's format description — NOT
 * invented): a header row with Payment Number / Order ID / VIN / Amount / Date
 * columns (names vary in case/spacing), then data rows. Example:
 *   Payment Number,Order ID,VIN,Amount,Payment Date
 *   PAY100482,10575115856,1HGCM82633A004352,300.00,2026-08-22
 *
 * Recognition (returns [] when NOT this format): the text must have a header line
 * whose comma-split names include an amount-ish column AND an id-ish column. We map
 * columns by header name so column ORDER is not assumed. payerLabel = "Manheim" by
 * convention (the Cox letter's supplier context); the exact broker is confirmed
 * downstream by signal-2 (payer→customer resolution), so a coarse label is fine.
 */
import type { ReconAdapter, EvidenceDraft } from "@/lib/recon-agent/adapters/types";
import { adapterTag, parseAmountAtBoundary, parseDateAtBoundary } from "@/lib/recon-agent/adapters/types";

const NAME = "cox-csv";
const PAYER_LABEL = "Manheim";

/** A header cell's classification. "order-ref" (the broker order/load id — the join
 *  key we WANT) is distinct from "pay-ref" (the payer's internal payment #, a
 *  fallback only), so the parser can PREFER the order id when both columns exist. */
type Col = "order-ref" | "invoice-ref" | "pay-ref" | "amount-paid" | "amount" | "date" | "vin" | "other";

/** Header-name → the field it feeds. Lowercased, non-alnum stripped, matched by
 *  inclusion. VIN/amount/date are checked before the ref columns so a "Payment Date"
 *  header maps to date, not pay-ref. */
function classifyHeader(h: string): Col {
  const k = h.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (k.includes("vin")) return "vin";
  if (k.includes("date")) return "date"; // before ref: "Payment Date" is a date
  // THE PER-ROW PAID AMOUNT, ahead of every other amount column. A real Cox letter
  // (captured 2026-08-14) carries the BATCH total in "Payment Amount" on EVERY row and the
  // row's own money in "Inv Amount Paid"/"Line Amount": taking the first amount-ish column
  // stamped $1,550.00 — the whole ACH — onto a $550.00 invoice and a $1,000.00 one alike.
  // "Withheld"/"Discount" are deductions, never the paid amount.
  if (k.includes("withheld") || k.includes("discount")) return "other";
  if (k.includes("amountpaid") || k.includes("amtpaid") || k.includes("lineamount")) return "amount-paid";
  if (k.includes("amount") || k.includes("amt") || k.includes("total")) return "amount";
  // The broker ORDER/LOAD id — the join key we prefer as the ref.
  if (k.includes("order") || k.includes("load")) return "order-ref";
  // The payer's INVOICE number — on the Cox letter this column carries OUR load number, and
  // it is the only populated join key when the letter's "Work Order" column is blank.
  if (k.includes("invoiceno") || k.includes("invoicenumber") || k.includes("invoice")) return "invoice-ref";
  // The payer's own payment #/ref — a fallback ref only.
  if (k.includes("payment") || k.includes("pay") || k.includes("ref")) return "pay-ref";
  return "other";
}

/**
 * Split a CSV-ish line into trimmed cells using ONE delimiter for the whole document.
 *
 * It used to treat comma AND tab as delimiters simultaneously, which mis-parses a real Cox
 * letter (captured 2026-08-14): its "Invoice Number" cell ends in a stray TAB
 * ("10639029730\t"), so a tab-aware split produced 24 cells against a 23-cell header and
 * shifted EVERY later column by one — the ref column landed on the VIN and the parse looked
 * plausible while being wrong from column 8 onward. A document is comma-delimited or
 * tab-delimited, never both; the caller decides once from the header line.
 * Quoted cells keep their delimiters — a minimal quote-aware split, enough for these letters.
 */
function splitCsvLine(line: string, delimiter: "," | "\t"): string[] {
  const cells: string[] = [];
  let cur = "";
  let inQuote = false;
  for (const ch of line) {
    if (ch === '"') inQuote = !inQuote;
    else if (ch === delimiter && !inQuote) {
      cells.push(cur.trim());
      cur = "";
    } else cur += ch;
  }
  cells.push(cur.trim());
  return cells;
}

/** The document's delimiter: comma when the text has any, else tab. Pure. */
function delimiterOf(text: string): "," | "\t" {
  return text.includes(",") ? "," : "\t";
}

function parse(text: string): EvidenceDraft[] {
  if (typeof text !== "string" || text.trim() === "") return [];
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.length > 0);
  if (lines.length < 2) return []; // need a header + at least one data row

  // Find the header line — the first line with ≥2 cells that map to BOTH an amount column
  // AND a load-grade join key (the broker ORDER/LOAD id, or the payer's INVOICE NUMBER, which
  // is what the real Cox letter puts our load number in). Recognition REQUIRES one of those
  // two (F4): a generic CSV with only a bare Payment/Pay + Total header (e.g. an unrelated
  // accounting export "Payee,Payment,Total") must NOT be claimed as Cox — pay-ref alone is too
  // generic; it falls through to a more-specific adapter or the LLM.
  const delimiter = delimiterOf(text);
  let headerIdx = -1;
  let colMap: Col[] = [];
  for (let i = 0; i < lines.length; i++) {
    const cells = splitCsvLine(lines[i], delimiter);
    if (cells.length < 2) continue;
    const map = cells.map(classifyHeader);
    const hasAmount = map.includes("amount") || map.includes("amount-paid");
    const hasJoinKey = map.includes("order-ref") || map.includes("invoice-ref");
    if (hasAmount && hasJoinKey) {
      headerIdx = i;
      colMap = map;
      break;
    }
  }
  if (headerIdx === -1) return []; // not a Cox CSV

  // The join ref: the broker order/load id when the row populates it, else the invoice number.
  // BOTH are read per row (below) because the captured letter carries an EMPTY "Work Order"
  // column beside a populated "Invoice Number" — a column-level choice would have picked the
  // blank one and dropped every row.
  const orderRefCol = colMap.indexOf("order-ref");
  const invoiceRefCol = colMap.indexOf("invoice-ref");
  // The row's OWN paid amount wins over any batch/invoice-level amount column.
  const paidCol = colMap.indexOf("amount-paid");
  const amountCol = paidCol >= 0 ? paidCol : colMap.indexOf("amount");
  const dateCol = colMap.indexOf("date");
  const vinCol = colMap.indexOf("vin");

  const drafts: EvidenceDraft[] = [];
  for (let i = headerIdx + 1; i < lines.length; i++) {
    const cells = splitCsvLine(lines[i], delimiter);
    // DROP a ragged/truncated row that doesn't even reach the amount column (F5): the
    // header ALWAYS has an amount column (recognition requires it), so a row too short
    // to include it is a mis-split (unquoted comma) or a truncation — NOT a genuinely
    // amount-less remittance (that would carry a present-but-empty amount cell). Booking
    // it as an amountCents:null "named no amount" row would silently hide a corrupt
    // parse; drop it with a reason instead (never fabricate a held row).
    if (amountCol >= 0 && cells.length <= amountCol) continue;
    const orderRef = orderRefCol >= 0 ? (cells[orderRefCol] ?? "") : "";
    const invoiceRef = invoiceRefCol >= 0 ? (cells[invoiceRefCol] ?? "") : "";
    const ref = orderRef || invoiceRef;
    if (!ref) continue; // a row naming neither an order id nor an invoice number can't be matched
    const amountRaw = amountCol >= 0 ? cells[amountCol] : null;
    const { cents, reject } = parseAmountAtBoundary(amountRaw);
    // A present-but-garbage amount drops the row (never a fabricated $0 — C-5); an
    // ABSENT amount yields null cents (a valid no-amount evidence row, held later).
    if (reject) continue;
    drafts.push({
      payerLabel: PAYER_LABEL,
      claimedRef: ref,
      amountCents: cents,
      evidenceDate: dateCol >= 0 ? parseDateAtBoundary(cells[dateCol]) : null,
      parsedBy: adapterTag(NAME),
      rawExtract: {
        ref,
        // Which column the ref came from, so a card shows WHICH key the payer printed.
        refColumn: orderRef ? "order" : "invoice",
        amount: amountRaw,
        amountColumn: paidCol >= 0 ? "row-paid" : "document",
        date: dateCol >= 0 ? cells[dateCol] : null,
        vin: vinCol >= 0 ? cells[vinCol] : null,
      },
    });
  }
  return drafts;
}

export const coxCsvAdapter: ReconAdapter = { name: NAME, parse };
