/**
 * C-16 guard for an archived-corpus sweep: re-read every source .eml that produced adapter
 * lines and prove the extraction against the document's OWN printed text.
 *
 * For each source document it prints:
 *   - the sum of the adapter lines the sweep extracted from it,
 *   - every "total"-looking amount the document itself prints,
 *   - whether the line sum equals one of those printed totals (cross-foot PASS/FAIL/NO-TOTAL),
 *   - the verbatim text line containing each claimed reference (the audit's source row).
 *
 * A document whose rows do not foot to its own stated total must NOT be booked from — that is
 * the batch-total trap (one row carrying the whole batch) in the other direction.
 *
 * Usage: node .audit-build/crossfoot-archived.mjs --emails=<sweep.json> --out=<report.md> [--json=<out.json>]
 *        [--raw-dir=<dir of .eml files, when the sweep came from IMAP rather than object storage>]
 */
import "dotenv/config";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { simpleParser } from "mailparser";
import { getDocumentStream } from "@/lib/storage";
import { extractBlobs } from "@/lib/recon-agent/gmail-message-intake";

function arg(name: string, fallback?: string): string {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  if (hit) return hit.slice(name.length + 3);
  if (fallback !== undefined) return fallback;
  throw new Error(`missing required --${name}=`);
}
const money = (c: number) => `$${(c / 100).toLocaleString("en-US", { minimumFractionDigits: 2 })}`;
/** "1,234.56" → 123456 integer cents. Never a float sum (money.ts discipline). */
function toCents(token: string): number {
  const [d, c = "00"] = token.replace(/[$,\s]/g, "").split(".");
  return Number(d) * 100 + Number(c.padEnd(2, "0").slice(0, 2));
}

interface SweptLine { claimedRef: string; amountCents: number | null; parsedBy: string; payerLabel: string }
interface SweptEmail {
  documentId: string; storageKey: string; messageId: string | null; date: string | null;
  from: string; subject: string; attachments: string[]; lines: SweptLine[];
}

/** `--raw-dir=` reads a local .eml corpus (a read-only IMAP sweep) instead of object storage;
 *  the sweep's `storageKey` is then the file name inside that directory. */
const rawDir = arg("raw-dir", "");

async function readAll(key: string): Promise<Buffer> {
  if (rawDir) return readFileSync(join(rawDir, key));
  const stream = await getDocumentStream(key);
  const chunks: Buffer[] = [];
  for await (const c of stream) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c as string));
  return Buffer.concat(chunks);
}

/** Amounts the document prints next to a total-ish word — the cross-foot comparands. */
function printedTotals(text: string): number[] {
  const out = new Set<number>();
  // The label and its value are often separated by newlines (Cox/Manheim print every table
  // cell on its own line), so the gap is allowed to span lines — but only non-numeric filler,
  // so a label can never capture the amount of a DIFFERENT row further down.
  const re = /(?:total|amount\s+paid|payment\s+amount|net\s+amount|check\s+amount|grand\s+total|ach\s+amount)[^$0-9]{0,60}\$?\s?([\d,]+\.\d{2})/gi;
  for (const m of text.matchAll(re)) out.add(toCents(m[1]));
  return [...out];
}

async function main() {
  const emailsPath = arg("emails");
  const outPath = arg("out");
  const jsonPath = arg("json", "");
  const doc = JSON.parse(readFileSync(emailsPath, "utf8")) as { emails: SweptEmail[] };
  const withLines = doc.emails.filter((e) => e.lines.length > 0);

  const results: Array<{
    documentId: string; subject: string; from: string; date: string | null; messageId: string | null;
    lineCount: number; lineSumCents: number; printedTotals: number[]; verdict: string;
    rows: Array<{ ref: string; amountCents: number | null; parsedBy: string; sourceRow: string | null }>;
  }> = [];

  for (const e of withLines) {
    let text = "";
    try {
      const mail = await simpleParser(await readAll(e.storageKey));
      const { blobs } = await extractBlobs(mail);
      text = `Subject: ${mail.subject ?? ""}\n` + blobs.map((b) => b.text).join("\n");
    } catch (err) {
      results.push({
        documentId: e.documentId, subject: e.subject, from: e.from, date: e.date, messageId: e.messageId,
        lineCount: e.lines.length, lineSumCents: 0, printedTotals: [], verdict: `READ-ERROR ${(err as Error).message}`,
        rows: [],
      });
      continue;
    }
    const lineSum = e.lines.reduce((s, l) => s + (l.amountCents ?? 0), 0);
    const totals = printedTotals(text);
    const nullAmounts = e.lines.filter((l) => l.amountCents == null).length;
    const verdict = nullAmounts > 0
      ? `AMOUNTLESS (${nullAmounts}/${e.lines.length} lines name no amount)`
      : totals.length === 0
        ? "NO-PRINTED-TOTAL"
        : totals.includes(lineSum)
          ? "CROSS-FOOT PASS"
          : `CROSS-FOOT FAIL (lines ${money(lineSum)} vs printed ${totals.map(money).join(", ")})`;

    const rows = e.lines.map((l) => {
      const bare = l.claimedRef.replace(/^0+/, "");
      const hit = text.split(/\r?\n/).find((ln) => ln.includes(l.claimedRef) || (bare.length > 4 && ln.includes(bare)));
      return { ref: l.claimedRef, amountCents: l.amountCents, parsedBy: l.parsedBy, sourceRow: hit ? hit.trim().slice(0, 220) : null };
    });
    results.push({
      documentId: e.documentId, subject: e.subject, from: e.from, date: e.date, messageId: e.messageId,
      lineCount: e.lines.length, lineSumCents: lineSum, printedTotals: totals, verdict, rows,
    });
  }

  const tally = results.reduce((m: Record<string, number>, r) => {
    const k = r.verdict.split(" (")[0];
    m[k] = (m[k] ?? 0) + 1;
    return m;
  }, {});
  const md: string[] = [];
  md.push("# Cross-foot: every extracted line against its own document\n");
  md.push(`Documents with extracted lines: **${results.length}**\n`);
  md.push("| Verdict | Documents |\n|---|---|");
  for (const [k, v] of Object.entries(tally).sort((a, b) => b[1] - a[1])) md.push(`| ${k} | ${v} |`);
  md.push("");
  for (const r of results.sort((a, b) => (a.date ?? "").localeCompare(b.date ?? ""))) {
    md.push(`## ${r.date?.slice(0, 10) ?? "?"} — ${r.subject}`);
    md.push(`- from: \`${r.from}\` · doc \`${r.documentId}\` · messageId \`${r.messageId ?? "—"}\``);
    md.push(`- lines: ${r.lineCount} summing ${money(r.lineSumCents)} · printed totals: ${r.printedTotals.length ? r.printedTotals.map(money).join(", ") : "none found"}`);
    md.push(`- **${r.verdict}**`);
    md.push("");
    md.push("| Ref | Line amount | Parsed by | Verbatim source row |");
    md.push("|---|---|---|---|");
    for (const row of r.rows) {
      md.push(`| ${row.ref} | ${row.amountCents == null ? "—" : money(row.amountCents)} | ${row.parsedBy} | ${row.sourceRow ? row.sourceRow.replace(/\|/g, "\\|") : "**NOT FOUND IN TEXT**"} |`);
    }
    md.push("");
  }
  writeFileSync(outPath, md.join("\n"));
  if (jsonPath) writeFileSync(jsonPath, JSON.stringify(results, null, 2));
  console.error(`[crossfoot] ${results.length} documents → ${outPath}`);
  console.error(`[crossfoot] ${JSON.stringify(tally)}`);
}

main().then(() => process.exit(0)).catch((err) => { console.error(err); process.exit(1); });
