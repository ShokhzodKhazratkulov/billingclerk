/**
 * Bank of America business-statement PDF → normalized deposit JSON for the billing audit.
 *
 * Reads ONLY the "Deposits and other credits" ledger (money IN). Withdrawals, checks and
 * fees are ignored — the audit asks "did the cash the brokers claim they sent actually
 * land", which is a credits-side question.
 *
 * Row shape in the extracted text: a MM/DD/YY date opens a row, the description may wrap
 * across several lines, and the amount is the trailing 1,234.56 token. Rows are split on
 * the date boundary rather than on newlines, so a wrapped ACH description stays intact.
 *
 * Cross-checked against the statement's own "Total deposits and other credits" figure —
 * a parse that does not foot to the bank's stated total EXITS NONZERO rather than handing
 * the audit a silently short ledger.
 *
 * Usage:
 *   node .audit-build/parse-bank.mjs --pdf=~/Downloads/eStmt_2026-07-31.pdf --out=/path/bank.json
 */
import { readFileSync, writeFileSync } from "node:fs";
import { extractText, getDocumentProxy } from "unpdf";

function arg(name: string, fallback?: string): string {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  if (hit) return hit.slice(name.length + 3).replace(/^~/, process.env.HOME ?? "~");
  if (fallback !== undefined) return fallback;
  throw new Error(`missing required --${name}=`);
}

interface BankDeposit {
  date: string;
  amountCents: number;
  description: string;
  payerLabel: string | null;
  ref: string | null;
  /** 1-based PDF page this credit was read from, and the raw row text — so a booking can cite
   *  the exact place in the statement it was verified against, not just "the statement". */
  page: number;
  rawRow: string;
  /** The statement file this row came from (basename), for multi-statement runs. */
  statement: string;
}

/** "1,234.56" → 123456. Integer cents, no float rounding drift. */
function toCents(token: string): number {
  const [dollars, cents = "00"] = token.replace(/,/g, "").split(".");
  return Number(dollars) * 100 + Number(cents.padEnd(2, "0").slice(0, 2));
}

/** The ACH originator name a BofA description opens with, before the DES:/ID: fields. */
function payerOf(description: string): string | null {
  const des = description.match(/^(.*?)\s+DES:/);
  if (des) return des[1].trim();
  const mobile = /BKOFAMERICA MOBILE|MOBILE DEPOSIT/i.test(description);
  if (mobile) return "MOBILE CHECK DEPOSIT";
  const card = description.match(/^CHECKCARD\s+\d{4}\s+(.+?)\s{2,}/);
  if (card) return card[1].trim();
  return description.split(/\s{2,}/)[0]?.trim() || null;
}

/** The payer's own trace/reference id, when the ACH addenda carries one. */
function refOf(description: string): string | null {
  const id = description.match(/\bID:([A-Za-z0-9-]+)/);
  if (id && id[1]) return id[1];
  const nte = description.match(/NTE\*ZZZ\*([A-Za-z0-9/-]+)/);
  if (nte) return nte[1];
  const iv = description.match(/REF\*IV\*([A-Za-z0-9-]+)/);
  if (iv) return iv[1];
  return null;
}

async function main() {
  const pdfPath = arg("pdf");
  const outPath = arg("out");

  const pdf = await getDocumentProxy(new Uint8Array(readFileSync(pdfPath)));
  const { text: pages } = await extractText(pdf, { mergePages: false });

  const deposits: BankDeposit[] = [];
  let statedTotalCents: number | null = null;

  const statementName = pdfPath.split("/").pop() ?? pdfPath;
  let pageNo = 0;
  for (const page of pages as string[]) {
    pageNo++;
    const start = page.indexOf("Deposits and other credits");
    if (start < 0) continue;
    // The account-summary page mentions the phrase too but carries no Date/Description
    // ledger — skip it rather than parsing the summary block as rows.
    const header = page.indexOf("Date Description Amount", start);
    if (header < 0) continue;

    const endMarkers = ["Total deposits and other credits", "Withdrawals and other debits"];
    let end = page.length;
    for (const m of endMarkers) {
      const at = page.indexOf(m, header);
      if (at >= 0 && at < end) end = at;
    }
    const totalMatch = page.slice(end).match(/Total deposits and other credits\s*\$?([\d,]+\.\d{2})/);
    if (totalMatch) statedTotalCents = toCents(totalMatch[1]);

    const section = page.slice(header + "Date Description Amount".length, end);
    // Split on the MM/DD/YY row opener, keeping the date with its row.
    const chunks = section.split(/(?=\b\d{2}\/\d{2}\/\d{2}\b)/);
    for (const chunk of chunks) {
      const m = chunk.match(/^(\d{2})\/(\d{2})\/(\d{2})\s+([\s\S]*)$/);
      if (!m) continue;
      const [, mm, dd, yy, rest] = m;
      const body = rest.replace(/\s+/g, " ").trim();
      // The amount is the LAST money-shaped token in the row.
      const amounts = [...body.matchAll(/(-?[\d,]+\.\d{2})(?!\d)/g)];
      if (amounts.length === 0) continue;
      const last = amounts[amounts.length - 1];
      const amountToken = last[1];
      if (amountToken.startsWith("-")) continue; // a credits-section debit correction
      const description = body.slice(0, last.index).replace(/\s+/g, " ").trim();
      if (!description) continue;
      deposits.push({
        date: `20${yy}-${mm}-${dd}`,
        amountCents: toCents(amountToken),
        description,
        payerLabel: payerOf(description),
        ref: refOf(description),
        page: pageNo,
        rawRow: chunk.replace(/\s+/g, " ").trim().slice(0, 300),
        statement: statementName,
      });
    }
  }

  const sum = deposits.reduce((n, d) => n + d.amountCents, 0);
  const fmt = (c: number) => `$${(c / 100).toLocaleString("en-US", { minimumFractionDigits: 2 })}`;
  console.error(`[bank] ${deposits.length} credits parsed, total ${fmt(sum)}`);
  if (statedTotalCents !== null) {
    console.error(`[bank] statement says ${fmt(statedTotalCents)}`);
    if (statedTotalCents !== sum) {
      console.error(
        `[bank] FOOTING FAILURE: parsed total is off by ${fmt(sum - statedTotalCents)} — the ledger is incomplete, refusing to write a short file.`
      );
      process.exit(2);
    }
    console.error(`[bank] foots to the statement total exactly.`);
  } else {
    console.error(`[bank] WARNING: no "Total deposits and other credits" line found — cannot verify footing.`);
  }

  writeFileSync(outPath, JSON.stringify(deposits, null, 2));
  console.error(`[bank] → ${outPath}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
