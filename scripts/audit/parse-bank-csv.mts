/**
 * Bank of America online-banking CSV export → the same normalized deposit JSON that
 * parse-bank-statement.mts emits for a statement PDF.
 *
 * WHY A SECOND READER: a statement PDF exists only after its cycle closes, so the freshest
 * deliveries never have bank coverage. The online-banking "Download transactions" CSV covers
 * any window up to today. Its shape (measured on `stmt (1).csv`, 2026-09-10):
 *
 *   Description,,Summary Amt.
 *   Beginning balance as of 07/31/2026,,"1,992.64"
 *   Total credits,,"157,161.76"
 *   Total debits,,"-157,525.48"
 *   Ending balance as of 09/10/2026,,"1,628.92"
 *   <blank>
 *   Date,Description,Amount,Running Bal.
 *   07/31/2026,Beginning balance as of 07/31/2026,,"1,992.64"
 *   07/31/2026,"MANHEIM US DES:EDI PYMNTS ID:63000134 INDN:…","1,600.00","3,592.64"
 *
 * Credits are the rows with a POSITIVE amount. The export's own "Total credits" figure is the
 * footing anchor: a parse that does not foot EXITS NONZERO rather than handing the audit a
 * short ledger. The running balance is also re-derived row by row, so a dropped or duplicated
 * row anywhere in the file (debits included) fails loudly.
 *
 * OVERLAP: the export's first day is the previous statement's last day. Pass the prior
 * statement's parsed JSON as --dedupe-against=<json>[,<json>] and any credit already present
 * there (same date, amount and description) is dropped and reported, so a combined ledger never
 * double-counts the boundary day.
 *
 * Usage:
 *   node .audit-build/parse-bank-csv.mjs --csv="~/Downloads/…/stmt (1).csv" --out=bank-csv.json \
 *     [--dedupe-against=bank-2026-07.json]
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dedupeBoundary, parseBofaTransactionCsv, type BankDeposit } from "./bank-csv";

function arg(name: string, fallback?: string): string {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  if (hit) return hit.slice(name.length + 3).replace(/^~/, process.env.HOME ?? "~");
  if (fallback !== undefined) return fallback;
  throw new Error(`missing required --${name}=`);
}

function main() {
  const csvPath = arg("csv");
  const outPath = arg("out");
  const dedupeAgainst = arg("dedupe-against", "").split(",").map((s) => s.trim()).filter(Boolean);
  const statementName = csvPath.split("/").pop() ?? csvPath;
  const p = parseBofaTransactionCsv(readFileSync(csvPath, "utf8"), statementName);

  const fmt = (c: number) => `$${(c / 100).toLocaleString("en-US", { minimumFractionDigits: 2 })}`;
  console.error(`[bank-csv] ${p.credits.length} credits, total ${fmt(p.creditSum)}; export says ${fmt(p.statedCredits)}`);
  if (p.creditSum !== p.statedCredits) {
    console.error(`[bank-csv] FOOTING FAILURE: off by ${fmt(p.creditSum - p.statedCredits)} — refusing to write a short ledger.`);
    process.exit(2);
  }
  if (p.derivedEnding !== p.ending) {
    console.error(`[bank-csv] BALANCE FAILURE: rows re-derive an ending balance of ${fmt(p.derivedEnding)}, export says ${fmt(p.ending)}.`);
    process.exit(2);
  }
  console.error(`[bank-csv] foots exactly (credits) and re-derives the ending balance ${fmt(p.ending)} (debits ${fmt(p.debitSum)}).`);

  let kept = p.credits;
  if (dedupeAgainst.length) {
    const prior = dedupeAgainst.flatMap((f) => JSON.parse(readFileSync(f, "utf8")) as BankDeposit[]);
    const r = dedupeBoundary(p.credits, prior);
    kept = r.kept;
    console.error(`[bank-csv] dropped ${r.dropped.length} credits (${fmt(r.dropped.reduce((n, d) => n + d.amountCents, 0))}) already on the prior statement:`);
    for (const d of r.dropped) console.error(`           ${d.date} ${fmt(d.amountCents)} ${d.description.slice(0, 60)}`);
    const firstDay = p.credits[0]?.date;
    const boundary = kept.filter((d) => d.date === firstDay);
    if (boundary.length) {
      console.error(`[bank-csv] WARNING: ${boundary.length} boundary-day credit(s) NOT found on the prior statement — kept, check by hand:`);
      for (const d of boundary) console.error(`           ${d.date} ${fmt(d.amountCents)} ${d.description.slice(0, 60)}`);
    }
  }
  writeFileSync(outPath, JSON.stringify(kept, null, 2));
  console.error(`[bank-csv] → ${outPath} (${kept.length} credits, ${fmt(kept.reduce((n, d) => n + d.amountCents, 0))})`);
}

main();
