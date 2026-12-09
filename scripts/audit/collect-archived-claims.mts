/**
 * Build a booking CLAIMS file from the ARCHIVED remittance corpus (the .eml documents the
 * connected Gmail intake stored in object storage), for book-confirmed-payments.mts --claims.
 *
 * Same contract as collect-document-claims.mts (identical DocumentClaim shape) but the source
 * is the archived corpus rather than a fresh Gmail API query, so it needs no provider access.
 *
 * A line becomes a claim ONLY when every one of these holds — anything else is dropped with a
 * printed reason:
 *   - the sweep line names an amount (never a NULL-amount agent row),
 *   - its normalized ref resolves to EXACTLY ONE load in the book (10-prefix, VIN and external
 *     order id keyed exactly as the production matcher keys them),
 *   - that invoice is not already Paid,
 *   - the line amount EQUALS the invoice gross (a short/over-pay is a human's call),
 *   - the payer's document itself prints a verbatim row naming that ref, whose LAST money token
 *     equals the claimed amount (this is what book-confirmed-payments cross-foots), and
 *   - the document was sent BY the payer, not by us — a reply quoting our own dunning email is
 *     never evidence of payment (measured 2026-08-17: two such fabrications, DEFECT_LOG C-16).
 *
 * READ-ONLY. Writes nothing but the claims file.
 *
 * Usage:
 *   node .audit-build/collect-archived-claims.mjs --emails=<sweep.json> --out=<claims.json> [--raw-dir=<.eml dir>]
 */
import "dotenv/config";
import { writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { simpleParser } from "mailparser";
import prisma from "@/lib/db";
import { withOrg } from "@/lib/with-org";
import { getDocumentStream } from "@/lib/storage";
import { extractBlobs } from "@/lib/recon-agent/gmail-message-intake";
import { stripQuotedReply } from "@/lib/recon-agent/quoted-reply";
import { normalizeRef } from "@/lib/recon-agent/normalize";
import { dispatchAdapters } from "@/lib/recon-agent/adapters";
import { invoiceFaceValueCents } from "@/lib/money";

function arg(name: string, fallback?: string): string {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  if (hit) return hit.slice(name.length + 3);
  if (fallback !== undefined) return fallback;
  throw new Error(`missing required --${name}=`);
}
const money = (c: number | null) => (c === null ? "—" : `$${(c / 100).toFixed(2)}`);
/** Integer cents from a printed money token. Never float arithmetic (money.ts discipline). */
function toCents(token: string): number {
  const [d, c = "00"] = token.replace(/[$,\s]/g, "").split(".");
  return Number(d) * 100 + Number(c.padEnd(2, "0").slice(0, 2));
}
/** The amount book-confirmed-payments will read off this row: its LAST money token. */
function rowTotalCents(row: string): number | null {
  const m = row.match(/\d[\d,]*\.\d{2}/g);
  return m && m.length ? toCents(m[m.length - 1]) : null;
}

/** Our own outbound addresses — a document from us can never be a payer's payment evidence. */
const OUR_SENDERS = /jkxlogistics@gmail\.com|@jkxlogistics\./i;

interface SweptLine {
  payerLabel: string; claimedRef: string; normalizedRef: string;
  amountCents: number | null; evidenceDate: string | null; parsedBy: string; origin: string;
}
interface SweptEmail {
  documentId: string; storageKey: string; messageId: string | null; date: string | null;
  from: string; subject: string; attachments: string[]; lines: SweptLine[];
}
interface DocumentClaim {
  loadNumber: string;
  amountCents: number;
  reference: string;
  paidDate: string | null;
  proof: string;
  evidence: {
    messageId: string | null; from: string; subject: string; sentAt: string | null;
    attachment: string | null; sourceRow: string | null; parsedBy: string;
  };
}

/** `--raw-dir=` reads a local .eml corpus (a read-only IMAP sweep) instead of object storage;
 *  the sweep's `storageKey` is then the file name inside that directory. */
function rawDirArg(): string {
  return process.argv.find((a) => a.startsWith("--raw-dir="))?.slice("--raw-dir=".length) ?? "";
}

async function readAll(key: string): Promise<Buffer> {
  const rawDir = rawDirArg();
  if (rawDir) return readFileSync(join(rawDir, key));
  const stream = await getDocumentStream(key);
  const chunks: Buffer[] = [];
  for await (const c of stream) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c as string));
  return Buffer.concat(chunks);
}


/**
 * The payer's own printed row for this reference, as ONE line.
 *
 * A remittance is a TABLE, and how its cells land in text depends on the sender: Syngin and
 * CarsArrive print one line per row, while Cox/Manheim's HTML→text conversion puts EVERY CELL
 * on its own line, so no single line ever carries both the invoice number and its amount. The
 * row is still verbatim and contiguous — it is just spread over consecutive lines — so the
 * window from the reference line forward to the first line naming the claimed amount is
 * joined and returned. Nothing outside that contiguous window is ever included, and a window
 * that never reaches the amount returns null (the claim is then dropped, never guessed).
 */
function findVerbatimRow(lines: string[], ref: string, bare: string, amountCents: number): string | null {
  const MAX_CELL_LINES = 12;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (!(l.includes(ref) || (bare.length > 4 && l.includes(bare)))) continue;
    if (rowTotalCents(l) === amountCents) return l;
    const parts: string[] = [l];
    for (let j = i + 1; j < Math.min(i + 1 + MAX_CELL_LINES, lines.length); j++) {
      const next = lines[j];
      // A new record started before the amount was reached — this row does not name it.
      if (!next.includes(ref) && !(bare.length > 4 && next.includes(bare)) && /^\s*\d{8,12}\s*$/.test(next)) break;
      parts.push(next);
      if (rowTotalCents(next) === amountCents) return parts.join(" ").replace(/\s+/g, " ").trim();
    }
  }
  // FLAT-TEXT FALLBACK: a PDF text layer often arrives as ONE line (unpdf on the Syngin
  // VENDPYMT voucher: the whole transaction table is a single string), so there are no lines
  // to window over. Cut the contiguous substring that starts at this reference and stops at
  // the next row's start marker — a date, a TOTAL label, or another reference — then end it at
  // its own last money token. Still verbatim, still contiguous, and it can never reach into a
  // neighbouring row's cells.
  return flatTextRow(lines.join(" "), ref, bare, amountCents);
}

/** The adapter's own row for this ref+amount — accepted ONLY when it is printed verbatim in the
 *  document (whitespace-normalised) and its LAST money token is the claimed amount, the same
 *  test the line finder applies. A row the adapter composed (not printed) can never qualify. */
function adapterVerbatimRow(
  rows: { ref: string; amountCents: number | null; row: string }[],
  text: string,
  ref: string,
  amountCents: number
): string | null {
  const flat = text.replace(/\s+/g, " ");
  for (const r of rows) {
    if (r.ref !== ref || r.amountCents !== amountCents) continue;
    const row = r.row.replace(/\s+/g, " ").trim();
    if (flat.includes(row) && rowTotalCents(row) === amountCents) return row;
  }
  return null;
}

function flatTextRow(text: string, ref: string, bare: string, amountCents: number): string | null {
  const needle = text.includes(ref) ? ref : bare.length > 4 && text.includes(bare) ? bare : null;
  if (!needle) return null;
  for (let from = 0; ; ) {
    const at = text.indexOf(needle, from);
    if (at < 0) return null;
    from = at + needle.length;
    const rest = text.slice(at + needle.length);
    // Where the NEXT record begins: a date cell, a totals label, or a different reference.
    const stop = rest.search(/\d{2}\/\d{2}\/\d{4}|\bTOTAL\b|\b\d{8,12}\b/);
    const row = needle + (stop >= 0 ? rest.slice(0, stop) : rest.slice(0, 240));
    const amounts = row.match(/\d[\d,]*\.\d{2}/g);
    if (!amounts || amounts.length === 0) continue;
    const lastAt = row.lastIndexOf(amounts[amounts.length - 1]);
    const trimmed = row.slice(0, lastAt + amounts[amounts.length - 1].length).replace(/\s+/g, " ").trim();
    if (rowTotalCents(trimmed) === amountCents) return trimmed;
  }
}

async function main() {
  const emailsPath = arg("emails");
  const outPath = arg("out");
  const orgArg = arg("org", "");
  const orgs = await prisma.organization.findMany({ select: { id: true } });
  const orgId = orgArg || process.env.GMAIL_ORG_ID || (orgs.length === 1 ? orgs[0].id : "");
  if (!orgId) throw new Error("cannot resolve orgId; pass --org=<id> or set GMAIL_ORG_ID");

  const financials = await withOrg(orgId, async (tx) =>
    tx.financials.findMany({
      where: { orgId },
      select: {
        id: true, grossRate: true, invoiceAccessorialCents: true, invoiceStatus: true,
        load: {
          select: {
            loadNumber: true, vin: true,
            customer: { select: { name: true } },
            order: { select: { externalOrderId: true, vehicles: { where: { voidedAt: null }, select: { normalizedVin: true } } } },
          },
        },
      },
    })
  );
  // Key the book exactly as the production matcher keys it (book-confirmed-payments.mts).
  const byKey = new Map<string, typeof financials>();
  const addKey = (raw: string | null | undefined, f: (typeof financials)[number]) => {
    const k = normalizeRef(raw);
    if (!k) return;
    const b = byKey.get(k) ?? [];
    if (!b.some((x) => x.id === f.id)) b.push(f);
    byKey.set(k, b);
  };
  for (const f of financials) {
    addKey(f.load?.loadNumber, f);
    const n = normalizeRef(f.load?.loadNumber);
    if (n && /^\d+$/.test(n)) addKey(`10${n}`, f);
    addKey(f.load?.vin, f);
    addKey(f.load?.order?.externalOrderId, f);
    for (const v of f.load?.order?.vehicles ?? []) addKey(v.normalizedVin, f);
  }

  const doc = JSON.parse(readFileSync(emailsPath, "utf8")) as { emails: SweptEmail[] };
  const claims: DocumentClaim[] = [];
  const dropped: string[] = [];
  const seen = new Set<string>();

  for (const e of doc.emails) {
    if (e.lines.length === 0) continue;
    if (OUR_SENDERS.test(e.from)) {
      dropped.push(`${e.subject.slice(0, 60)}: sent by US, not the payer — not payment evidence`);
      continue;
    }
    let text = "";
    let adapterRows: { ref: string; amountCents: number | null; row: string }[] = [];
    try {
      const mail = await simpleParser(await readAll(e.storageKey));
      const { blobs } = await extractBlobs(mail);
      // Same cleaning the extractors saw, so a row that only exists inside OUR quoted chase
      // email cannot be cited as the payer's own printed row.
      text = blobs.map((b) => stripQuotedReply(b.text)).join("\n");
      // The adapters' OWN verbatim rows (rawExtract.row), for tables the line heuristics below
      // cannot cut — a flattened HTML voucher whose next cell is a date or a second id (ACERTUS
      // "17917881 8/22/2026 $388.00 $388.00", ACV "Bill #16117222-T 12172368 … $675.00", PAL
      // "Invoice 714411 July 2, 2026 800.00 0.00 800.00"). Same blob preparation as intake.
      const withSubject = [
        `Subject: ${mail.subject ?? ""}\n${blobs[0]?.origin === "body" ? stripQuotedReply(blobs[0].text) : ""}`,
        ...blobs.filter((b) => b.origin !== "body").map((b) => stripQuotedReply(b.text)),
      ];
      adapterRows = withSubject.flatMap((t) => dispatchAdapters(t)).flatMap((d) => {
        const row = (d.rawExtract as { row?: unknown } | undefined)?.row;
        return typeof row === "string" && row.trim() ? [{ ref: d.claimedRef, amountCents: d.amountCents, row }] : [];
      });
    } catch (err) {
      dropped.push(`${e.subject.slice(0, 60)}: could not re-read source document (${(err as Error).message})`);
      continue;
    }
    const lines = text.split(/\r?\n/);

    for (const line of e.lines) {
      const label = `${e.date?.slice(0, 10) ?? "?"} ${e.subject.slice(0, 50)} ref=${line.claimedRef}`;
      if (line.amountCents === null) { dropped.push(`${label}: line names no amount`); continue; }
      const hits = byKey.get(line.normalizedRef) ?? [];
      if (hits.length === 0) { dropped.push(`${label}: no load carries this reference`); continue; }
      if (hits.length > 1) { dropped.push(`${label}: ambiguous — ${hits.length} loads carry this reference`); continue; }
      const f = hits[0];
      const ln = f.load?.loadNumber;
      if (!ln) { dropped.push(`${label}: matched invoice has no load number`); continue; }
      if (f.invoiceStatus === "Paid") { dropped.push(`${label}: already Paid`); continue; }
      // The invoice FACE (rate + approved accessorials) — the basis production matches on (C-67).
      const face = invoiceFaceValueCents(f.grossRate, f.invoiceAccessorialCents);
      if (line.amountCents !== face) {
        dropped.push(`${label}: claims ${money(line.amountCents)} against invoice ${money(face)} — short/over-pay, human decides`);
        continue;
      }
      const bare = line.claimedRef.replace(/^0+/, "");
      const row = findVerbatimRow(lines, line.claimedRef, bare, line.amountCents)
        ?? adapterVerbatimRow(adapterRows, text, line.claimedRef, line.amountCents);
      if (!row) {
        dropped.push(`${label}: no verbatim printed row whose last amount is ${money(line.amountCents)}`);
        continue;
      }
      if (seen.has(ln)) { dropped.push(`${label}: a claim for load ${ln} already exists`); continue; }
      seen.add(ln);
      claims.push({
        loadNumber: ln,
        amountCents: line.amountCents,
        reference: line.claimedRef,
        paidDate: line.evidenceDate ?? e.date ?? null,
        proof: `${line.parsedBy} row in "${e.subject.slice(0, 80)}" from ${e.from}`,
        evidence: {
          messageId: e.messageId,
          from: e.from,
          subject: e.subject,
          sentAt: e.date,
          attachment: line.origin === "attachment" ? (e.attachments[0] ?? "(attachment)") : null,
          sourceRow: row.trim().slice(0, 300),
          parsedBy: line.parsedBy,
        },
      });
    }
  }

  writeFileSync(outPath, JSON.stringify(claims, null, 2));
  const total = claims.reduce((s, c) => s + c.amountCents, 0);
  console.error(`[claims] ${claims.length} claims, ${money(total)} → ${outPath}`);
  console.error(`[claims] dropped ${dropped.length} lines:`);
  for (const d of dropped) console.error(`   - ${d}`);
}

main().then(() => process.exit(0)).catch((err) => { console.error(err); process.exit(1); });
