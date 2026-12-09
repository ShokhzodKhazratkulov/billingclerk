/**
 * The pure half of parse-bank-csv.mts: read a Bank of America online-banking transaction export
 * into credits, prove it against its own summary block, and drop boundary-day credits already on
 * the prior statement. No filesystem, no process — tests/audit/bank-csv.test.ts pins it.
 */
import { toCentsStrict } from "@/lib/money";

export interface BankDeposit {
  date: string;
  amountCents: number;
  description: string;
  payerLabel: string | null;
  ref: string | null;
  /** For a CSV the locator is the 1-based FILE LINE, not a PDF page. */
  page: number;
  rawRow: string;
  statement: string;
}

/** "1,234.56" / "-1,234.56" / "0.00" → signed integer cents, through money.ts (never a float, never
 *  a hand-rolled conversion). Throws on anything that is not a two-decimal money token (C-5). */
export function toSignedCents(token: string): number {
  const t = token.trim();
  if (!/^-?[\d,]+\.\d{2}$/.test(t)) throw new Error(`not a money token: ${JSON.stringify(token)}`);
  const abs = t.replace(/^-/, "");
  if (/^[0,]+\.00$/.test(abs)) return 0; // a zero balance is legal; toCentsStrict refuses zero
  const cents = toCentsStrict(abs);
  return t.startsWith("-") ? -cents : cents;
}

/** RFC-4180 field splitter for one line (quoted fields may hold commas; "" is an escaped quote). */
export function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") { out.push(cur); cur = ""; }
    else cur += ch;
  }
  out.push(cur);
  return out;
}

/**
 * One transaction row, read RIGHT-ANCHORED. BofA does not escape quotes inside a quoted
 * description — measured: `"Zelle payment to X for "brakes, bearing"; Conf# …","-600.00",…` —
 * so a standard CSV split shifts every column after the memo. The last two fields are always
 * the amount (money or empty) and the running balance (money), so anchor on them and treat
 * everything between the date and the amount as the description.
 */
export function splitTransactionRow(line: string, lineNo: number): [string, string, string, string] {
  const m = line.trimEnd().match(
    /^(\d{2}\/\d{2}\/\d{4}),(.*),(?:"(-?[\d,]+\.\d{2})"|(-?[\d,]+\.\d{2})|),(?:"(-?[\d,]+\.\d{2})"|(-?[\d,]+\.\d{2}))$/
  );
  if (!m) throw new Error(`line ${lineNo}: not a Date,Description,Amount,Running Bal. row: ${JSON.stringify(line)}`);
  const desc = m[2].startsWith('"') && m[2].endsWith('"') ? m[2].slice(1, -1) : m[2];
  return [m[1], desc, m[3] ?? m[4] ?? "", m[5] ?? m[6]];
}

/** Same originator/ref extraction as parse-bank-statement.mts, so both readers attribute alike. */
export function payerOf(description: string): string | null {
  const des = description.match(/^(.*?)\s+DES:/);
  if (des) return des[1].trim();
  if (/BKOFAMERICA MOBILE|MOBILE DEPOSIT/i.test(description)) return "MOBILE CHECK DEPOSIT";
  const card = description.match(/^CHECKCARD\s+\d{4}\s+(.+?)\s{2,}/);
  if (card) return card[1].trim();
  return description.split(/\s{2,}/)[0]?.trim() || null;
}
export function refOf(description: string): string | null {
  const id = description.match(/\bID:([A-Za-z0-9-]+)/);
  if (id && id[1]) return id[1];
  const nte = description.match(/NTE\*ZZZ\*([A-Za-z0-9/-]+)/);
  if (nte) return nte[1];
  const iv = description.match(/REF\*IV\*([A-Za-z0-9-]+)/);
  if (iv) return iv[1];
  return null;
}

export const squash = (s: string) => s.replace(/\s+/g, " ").trim();


export interface ParsedBankCsv {
  credits: BankDeposit[];
  statedCredits: number;
  creditSum: number;
  debitSum: number;
  beginning: number;
  ending: number;
  /** The ending balance the rows re-derive from the beginning balance. */
  derivedEnding: number;
}

/** Parse the export. THROWS on any structural problem (no header, no summary block, a row that
 *  is not Date,Description,Amount,Running Bal., a running balance that does not re-derive). The
 *  caller decides what a footing mismatch means (the CLI refuses to write). */
export function parseBofaTransactionCsv(text: string, statementName: string): ParsedBankCsv {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  let statedCredits: number | null = null;
  let beginning: number | null = null;
  let ending: number | null = null;
  let headerAt = -1;
  for (let i = 0; i < lines.length; i++) {
    const cells = splitCsvLine(lines[i]);
    const label = cells[0]?.trim() ?? "";
    if (/^Total credits$/i.test(label)) statedCredits = toSignedCents(cells[2]);
    if (/^Beginning balance as of/i.test(label) && headerAt < 0) beginning = toSignedCents(cells[2]);
    if (/^Ending balance as of/i.test(label)) ending = toSignedCents(cells[2]);
    if (label === "Date" && /Description/i.test(cells[1] ?? "")) { headerAt = i; break; }
  }
  if (headerAt < 0) throw new Error("no 'Date,Description,Amount,Running Bal.' header — not a BofA transaction export");
  if (statedCredits === null || beginning === null || ending === null) {
    throw new Error("summary block incomplete (need Beginning balance, Total credits, Ending balance) — refusing to parse an unanchored file");
  }
  const credits: BankDeposit[] = [];
  let running = beginning;
  let creditSum = 0;
  let debitSum = 0;
  for (let i = headerAt + 1; i < lines.length; i++) {
    if (!lines[i].trim()) continue;
    const [date, rawDesc, amount, bal] = splitTransactionRow(lines[i], i + 1);
    const dm = date.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
    if (!dm) throw new Error(`line ${i + 1}: unreadable date ${JSON.stringify(date)}`);
    const description = squash(rawDesc);
    if (!amount?.trim()) {
      // The opening "Beginning balance" row carries a balance and no amount.
      if (/^Beginning balance as of/i.test(description)) continue;
      throw new Error(`line ${i + 1}: row with no amount: ${JSON.stringify(lines[i])}`);
    }
    const cents = toSignedCents(amount);
    running += cents;
    if (bal?.trim() && toSignedCents(bal) !== running) {
      throw new Error(`line ${i + 1}: running balance re-derives to ${running} but the file says ${bal} — a row is missing or duplicated`);
    }
    if (cents > 0) {
      creditSum += cents;
      credits.push({
        date: `${dm[3]}-${dm[1]}-${dm[2]}`,
        amountCents: cents,
        description,
        payerLabel: payerOf(description),
        ref: refOf(description),
        page: i + 1,
        rawRow: squash(lines[i]).slice(0, 400),
        statement: statementName,
      });
    } else debitSum += cents;
  }
  return { credits, statedCredits, creditSum, debitSum, beginning, ending, derivedEnding: running };
}

/**
 * Drop the export's credits that the prior statement already carries (its first day is the prior
 * statement's last). Pass 1: same date + amount + first 40 alphanumerics of the description.
 * Pass 2, boundary day ONLY: same date + amount — the PDF and the CSV word card refunds
 * differently. Count-based, so two genuine same-key credits can never both be dropped.
 */
export function dedupeBoundary(credits: BankDeposit[], prior: BankDeposit[]): { kept: BankDeposit[]; dropped: BankDeposit[] } {
  const key = (d: BankDeposit) => `${d.date}|${d.amountCents}|${d.description.replace(/[^A-Za-z0-9]/g, "").slice(0, 40).toUpperCase()}`;
  const dayAmount = (d: BankDeposit) => `${d.date}|${d.amountCents}`;
  const byKey = new Map<string, number>();
  const byDayAmount = new Map<string, number>();
  for (const d of prior) {
    byKey.set(key(d), (byKey.get(key(d)) ?? 0) + 1);
    byDayAmount.set(dayAmount(d), (byDayAmount.get(dayAmount(d)) ?? 0) + 1);
  }
  const take = (m: Map<string, number>, k: string) => {
    const n = m.get(k) ?? 0;
    if (n > 0) m.set(k, n - 1);
    return n > 0;
  };
  const dropped: BankDeposit[] = [];
  const firstDay = credits[0]?.date;
  let kept = credits.filter((d) => {
    if (!take(byKey, key(d))) return true;
    take(byDayAmount, dayAmount(d));
    dropped.push(d);
    return false;
  });
  kept = kept.filter((d) => {
    if (d.date !== firstDay || !take(byDayAmount, dayAmount(d))) return true;
    dropped.push(d);
    return false;
  });
  return { kept, dropped };
}
