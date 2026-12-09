/**
 * THREE-WAY BILLING AUDIT — the Haulspan book × the bank ledger × every payer remittance, per
 * payer FAMILY (scripts/audit/payer-families.ts). Built for the 2026-09-10 audit, which found
 * that a remittance joined to the bank credit it rides on is the only evidence that settles both
 * directions at once: "is this open invoice paid?" and "is this Paid invoice backed by cash?".
 *
 * READ-ONLY: consumes JSON files, writes JSON + markdown. No database, no network, no writes.
 *
 * Joins (strongest first):
 *   J1 bank ACH names a load (addenda token == load key, or a broker order inside our number)
 *   J2 remittance document ↔ bank credit: Cox paper document no. == ACH ID; ACV voucher ref ==
 *      ACH NTE; Supplier Details Letter "Payment Number" == ACH ID; otherwise same family +
 *      amount == document total + |Δdate| ≤ 10d, and only a UNIQUE nearest credit
 *   J3 remittance line names a load (production normalizeRef); a split order (N + N-1) only when
 *      the line equals the siblings' summed face; a ref resolving to several of our loads is
 *      recorded as a duplicate, never as evidence; an unknown ref is re-tried by the VIN on the
 *      payer's row and by a one-character typo of our load number, inside the family only
 *   J4 bank amount == exactly one open invoice of the SAME family, date-plausible → STRONG only
 * Free-text lines count only when their document joined to a bank credit (offers and rate cons
 * were misread as payments). Verdicts never book: book-confirmed-payments.mts re-derives.
 *
 * Inputs:
 *   --book=      snapshot of loads/financials/payments/customers/evidence (withOrg, RepeatableRead)
 *   --bank=      credits JSON from parse-bank-statement.mts / parse-bank-csv.mts (footed)
 *   --emails=    one or more sweeps (fetch-archived-evidence.mts output, or an IMAP replay), comma-separated
 *   --crossfoot= matching crossfoot-archived.mts JSON (source rows + printed totals), comma-separated
 *   --corpus=    dump dir of archived .eml text (for fields no adapter emits); --imap-dir= likewise
 *   --out=       directory for three-way.json + three-way.md
 */
import { readFileSync, writeFileSync } from "node:fs";
import { normalizeRef } from "@/lib/recon-agent/normalize";
import { invoiceFaceValueCents } from "@/lib/money";
import { dayNumberUTC, parseDateDayStrict, toDayStringUTC } from "@/lib/date-utils";
import { familyOfBank, familyOfCustomer, familyOfSender, type Family } from "./payer-families";

const argv = (n: string, d?: string) => {
  const hit = process.argv.find((a) => a.startsWith(`--${n}=`));
  if (hit) return hit.slice(n.length + 3);
  if (d !== undefined) return d;
  throw new Error(`--${n}= required`);
};
const money = (c: number | null | undefined) => (c == null ? "—" : `$${(c / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const day = (s: string | Date | null | undefined) => (s ? toDayStringUTC(new Date(s)) : null);
/** Signed whole days a − b between two "YYYY-MM-DD" days, through date-utils (the repo's one
 *  authority for day math) — never instant arithmetic. Anything else is a bad input, not a 0. */
const dDays = (a: string, b: string) => {
  const da = parseDateDayStrict(a), db = parseDateDayStrict(b);
  if (!da || !db) throw new RangeError(`not a YYYY-MM-DD day: ${JSON.stringify(da ? b : a)}`);
  return dayNumberUTC(da) - dayNumberUTC(db);
};

// ------------------------------------------------------------------------------------ inputs
interface Fin { id: string; grossRate: number; invoiceAccessorialCents: number; invoiceStatus: string; invoiceNumber: string | null; invoicedAt: string | null; sentAt: string | null; dueDate: string | null; paidAmountCents: number | null; paidDate: string | null; paymentReference: string | null; writeOffCents: number | null }
interface LoadRow { id: string; loadNumber: string | null; orderId: string | null; status: string; customerName: string; customerId: string | null; vin: string | null; vehicleInfo: string | null; deliveryDate: string | null; pickupDate: string | null; createdAt: string; paymentMethod: string; financials: Fin | null }
interface Payment { id: string; financialsId: string; amountCents: number; direction: string; method: string; referenceNumber: string | null; receivedDate: string; actorKind: string; voidedAt: string | null }
interface Book { takenAt: string; loads: LoadRow[]; payments: Payment[]; customers: { id: string; name: string }[] }
interface Credit { date: string; amountCents: number; description: string; payerLabel: string | null; page: number; rawRow: string; statement: string }
interface Line { payerLabel: string; claimedRef: string; normalizedRef: string; amountCents: number | null; parsedBy: string; origin: string }
interface Email { documentId: string; gmMsgId?: string; messageId: string | null; date: string | null; from: string; domain: string; subject: string; attachments: string[]; lines: Line[] }
interface CrossFoot { documentId: string; printedTotals: number[]; verdict: string; rows: { ref: string; amountCents: number | null; sourceRow: string | null }[] }

const book: Book = JSON.parse(readFileSync(argv("book"), "utf8"));
const credits: Credit[] = JSON.parse(readFileSync(argv("bank"), "utf8"));
const emailFiles = argv("emails").split(",");
const crossFiles = argv("crossfoot", "").split(",").filter(Boolean);
const outDir = argv("out");
const bankFrom = credits.map((c) => c.date).sort()[0];
const bankTo = credits.map((c) => c.date).sort().at(-1)!;

// ------------------------------------------------------------------------------------ book
const custName = new Map(book.customers.map((c) => [c.id, c.name]));
interface Inv {
  loadId: string; finId: string; loadNumber: string; orderId: string | null; vin: string | null; customer: string; fam: Family | null;
  face: number; status: string; loadStatus: string; paymentMethod: string; delivered: string | null; pickup: string | null; created: string;
  paidAmount: number | null; paidDate: string | null; paymentReference: string | null; receipts: Payment[]; invoicedAt: string | null;
}
const receiptsByFin = new Map<string, Payment[]>();
for (const p of book.payments) {
  if (p.voidedAt) continue;
  const a = receiptsByFin.get(p.financialsId) ?? [];
  a.push(p);
  receiptsByFin.set(p.financialsId, a);
}
const invs: Inv[] = [];
for (const l of book.loads) {
  const f = l.financials;
  if (!f) continue;
  const customer = (l.customerId && custName.get(l.customerId)) || l.customerName || "";
  invs.push({
    loadId: l.id, finId: f.id, loadNumber: l.loadNumber ?? "", orderId: l.orderId, vin: l.vin?.trim().toUpperCase() || null,
    // money.ts owns the invoice face (and throws on a garbage/absent column instead of NaN).
    customer, fam: familyOfCustomer(customer), face: invoiceFaceValueCents(f.grossRate, f.invoiceAccessorialCents), status: f.invoiceStatus,
    loadStatus: l.status, paymentMethod: l.paymentMethod, delivered: day(l.deliveryDate), pickup: day(l.pickupDate), created: day(l.createdAt)!,
    paidAmount: f.paidAmountCents, paidDate: day(f.paidDate), paymentReference: f.paymentReference, receipts: receiptsByFin.get(f.id) ?? [],
    invoicedAt: day(f.invoicedAt),
  });
}
const isOpenAR = (i: Inv) => i.status !== "Paid" && i.loadStatus !== "Cancelled" && i.paymentMethod !== "COD" && !/^TEST/i.test(i.customer);
const byKey = new Map<string, Inv[]>();
const addKey = (k: string, i: Inv) => {
  if (!k || k.length < 4) return;
  const a = byKey.get(k) ?? [];
  if (!a.includes(i)) a.push(i);
  byKey.set(k, a);
};
for (const i of invs) {
  addKey(normalizeRef(i.loadNumber), i);
  if (i.orderId) addKey(normalizeRef(i.orderId), i);
  if (i.vin && i.vin.length === 17) addKey(`VIN:${i.vin}`, i);
}
const resolve = (raw: string): Inv[] => {
  const k = normalizeRef(raw);
  return byKey.get(k) ?? (raw.length === 17 ? byKey.get(`VIN:${raw.toUpperCase()}`) ?? [] : []);
};
// Split-order groups: "00408606" + "00408606-1" share the base key of the order the payer pays.
const splitGroup = new Map<string, Inv[]>();
for (const i of invs) {
  const base = i.loadNumber.replace(/-\d{1,2}$/, "");
  const k = normalizeRef(base);
  if (!k) continue;
  const a = splitGroup.get(k) ?? [];
  a.push(i);
  splitGroup.set(k, a);
}
// Segment index — a broker's own order number often sits INSIDE our load number
// ("ORD-76748-B1G2K0" is Beacon order 76748). Used ONLY for bank addenda and ONLY inside the
// credit's own family, so a 5-digit trace id can never reach another payer's load.
const bySegment = new Map<string, Inv[]>();
for (const i of invs) {
  for (const seg of i.loadNumber.split(/[^A-Za-z0-9]+/)) {
    if (!/^\d{5,}$/.test(seg) || seg === i.loadNumber) continue;
    const a = bySegment.get(seg) ?? [];
    a.push(i);
    bySegment.set(seg, a);
  }
}

// ------------------------------------------------------------------------------------ bank
interface CreditRow extends Credit { idx: number; fam: Family | null; refs: string[]; namedLoads: Inv[]; docs: string[]; attribution: string }
const creditRows: CreditRow[] = credits.map((c, idx) => {
  const fam = familyOfBank(c.payerLabel, c.description);
  const refs = new Set<string>();
  const d = c.description;
  for (const m of d.matchAll(/\b(?:DES|ID):\s?([A-Za-z0-9-]{4,})/g)) refs.add(m[1]);
  for (const m of d.matchAll(/PMT INFO:([^\\]+)/g)) for (const t of m[1].match(/[A-Za-z]*\d[A-Za-z0-9-]{3,}/g) ?? []) refs.add(t);
  for (const m of d.matchAll(/REF\*IV\*([A-Za-z0-9-]+)/g)) refs.add(m[1]);
  for (const m of d.matchAll(/Loads?:?\s*([\d &,]+)/gi)) for (const t of m[1].match(/\d{4,}/g) ?? []) refs.add(t);
  for (const m of d.matchAll(/\b(load|Inv #?|Inv)\s?([A-Za-z0-9-]{4,})/gi)) refs.add(m[2]);
  for (const m of d.matchAll(/"([A-Z]{2,}\d{4,})"/g)) refs.add(m[1]);
  const named: Inv[] = [];
  for (const r of refs) {
    const segHits = fam ? (bySegment.get(r) ?? []).filter((i) => i.fam?.key === fam.key) : [];
    for (const i of [...resolve(r), ...segHits]) {
      // A ref hit counts only inside the credit's own family (or when the load's family is unknown):
      // an ACH trace id that happens to equal some other broker's load number is noise.
      if (fam && i.fam && fam.key !== i.fam.key) continue;
      if (!named.includes(i)) named.push(i);
    }
  }
  return { ...c, idx, fam, refs: [...refs], namedLoads: named, docs: [], attribution: "" };
});

// ------------------------------------------------------------------------------------ email docs
const crossByDoc = new Map<string, CrossFoot>();
for (const f of crossFiles) for (const r of JSON.parse(readFileSync(f, "utf8")) as CrossFoot[]) crossByDoc.set(r.documentId, r);
interface Doc { key: string; source: string; documentId: string; gmMsgId?: string; date: string; from: string; subject: string; fam: Family | null; lines: Line[]; lineSum: number; totals: number[]; crossfoot: string; subjectRef: string | null; credits: number[] }
const docsByKey = new Map<string, Doc>();
const sweeps = emailFiles.map((f) => JSON.parse(readFileSync(f, "utf8")) as { emails: Email[] });
// The same RFC message in both corpora: the IMAP replay is extracted by the CURRENT adapters, the
// archive by whatever ran when it was stored (a pre-fix ACERTUS voucher read 2 × $291 where today
// reads 1 × $582; a load offer read as a $500 claim where today reads nothing). An archive copy of
// a message the IMAP sweep also holds is ignored — even when today's extraction yields no line.
const imapMessageIds = new Set(sweeps.flatMap((sw) => sw.emails.filter((e) => e.documentId.startsWith("imap:") && e.messageId).map((e) => e.messageId as string)));
for (const src of sweeps) {
  for (const e of src.emails) {
    if (!e.lines.length) continue;
    if (/jkx ?logistics/i.test(e.from) && !/netsuite|coxautoinc|acvauctions|carsarrive/i.test(e.from)) continue; // our own mail
    if (!e.documentId.startsWith("imap:") && e.messageId && imapMessageIds.has(e.messageId)) continue;
    const key = e.messageId ?? e.documentId;
    if (docsByKey.has(key)) continue;
    const cf = crossByDoc.get(e.documentId);
    const subjRef = e.subject.match(/paper document number\s*-\s*(\d+)/i)?.[1]
      ?? e.subject.match(/Payment Notification\s+(\d{8}\/\d+)/i)?.[1]
      ?? null;
    docsByKey.set(key, {
      key, source: e.documentId.startsWith("imap:") ? "imap" : "r2-archive", documentId: e.documentId, gmMsgId: e.gmMsgId,
      date: day(e.date)!, from: e.from, subject: e.subject, fam: familyOfSender(e.from, e.subject),
      // One payment line per (ref, amount): a Cox Supplier Details Letter prints a BASE row and a
      // Fuel Surcharge row that each repeat "Inv Amount Paid" for the same invoice — intake de-dupes
      // them, so the document total must too, or the letter "pays" twice its credit.
      lines: e.lines,
      lineSum: [...new Map(e.lines.map((l) => [`${normalizeRef(l.claimedRef)}|${l.amountCents}`, l.amountCents ?? 0])).values()].reduce((s, c) => s + c, 0),
      totals: cf?.printedTotals ?? [], crossfoot: cf?.verdict ?? "not-run", subjectRef: subjRef, credits: [],
    });
  }
}
const docs = [...docsByKey.values()].sort((a, b) => a.date.localeCompare(b.date));

// Document text, for joins that need a printed field no adapter emits (Cox "Payment Number").
// Archive docs: --corpus=<dir> (dump-archived-text index); IMAP docs: --imap-dir=<dir>/txt/<file>.
import { existsSync } from "node:fs";
const corpusDir = argv("corpus", "");
const imapDir = argv("imap-dir", "");
const corpusIndex = new Map<string, string>();
if (corpusDir && existsSync(`${corpusDir}/index.json`)) {
  for (const r of JSON.parse(readFileSync(`${corpusDir}/index.json`, "utf8")) as { documentId: string; file?: string }[]) if (r.file) corpusIndex.set(r.documentId, `${corpusDir}/txt/${r.file}`);
}
function docText(d: Doc): string {
  let p: string | undefined;
  if (d.documentId.startsWith("imap:") && imapDir) {
    const gm = d.documentId.slice(5);
    p = `${imapDir}/txt/${d.date}_${gm}.txt`;
    if (!existsSync(p)) p = undefined;
  } else p = corpusIndex.get(d.documentId);
  return p && existsSync(p) ? readFileSync(p, "utf8") : "";
}

// J2: remittance document ↔ bank credit
for (const d of docs) {
  if (!d.fam) continue;
  const fcredits = creditRows.filter((c) => c.fam?.key === d.fam!.key);
  let hit: CreditRow[] = [];
  // Cox's paper document number IS the ACH trace id (`ID:63032130`). A Supplier Details Letter has
  // no subject ref, but its CSV prints the same number in "Payment Number" — read it from the text.
  if (d.fam.key === "COX-READY" && d.subjectRef) hit = fcredits.filter((c) => c.description.includes(`ID:${d.subjectRef}`));
  if (!hit.length && d.fam.key === "COX-READY") {
    const text = docText(d);
    const ids = new Set(text.match(/\b6\d{7}\b/g) ?? []);
    hit = fcredits.filter((c) => [...ids].some((id) => c.description.includes(`ID:${id}`)) && c.amountCents === d.lineSum);
  }
  if (!hit.length && d.fam.key === "ACV" && d.subjectRef) hit = fcredits.filter((c) => c.description.includes(`NTE*ZZZ*${d.subjectRef}`));
  if (!hit.length) {
    const targets = new Set([d.lineSum, ...d.totals].filter((x) => x > 0));
    const cands = fcredits.filter((c) => targets.has(c.amountCents) && Math.abs(dDays(c.date, d.date)) <= 10);
    if (cands.length === 1) hit = cands;
    else if (cands.length > 1) {
      // nearest-after first (cash lands on/after the advice date); only accept a unique nearest
      const sorted = cands.map((c) => ({ c, dd: dDays(c.date, d.date) })).sort((a, b) => Math.abs(a.dd) - Math.abs(b.dd));
      if (sorted[0] && (!sorted[1] || Math.abs(sorted[1].dd) > Math.abs(sorted[0].dd))) hit = [sorted[0].c];
    }
  }
  for (const c of hit) {
    d.credits.push(c.idx);
    c.docs.push(d.key);
  }
}

// ------------------------------------------------------------------------------------ per-invoice evidence
interface Ev { kind: "bank-ref" | "remit" | "remit+cash" | "bank-amount"; amount: number | null; date: string; cite: string; fam: string | null; creditIdx?: number; docKey?: string; row?: string | null; multiShort?: boolean }
const evByInv = new Map<Inv, Ev[]>();
const push = (i: Inv, e: Ev) => {
  const a = evByInv.get(i) ?? [];
  a.push(e);
  evByInv.set(i, a);
};
const unmatchedRemit: { doc: Doc; line: Line }[] = [];
const crossFamilyRemit: { doc: Doc; line: Line; inv: Inv }[] = [];
const ambiguousRemit: { doc: Doc; line: Line; invs: Inv[] }[] = [];
const refMismatch: { doc: Doc; line: Line; inv: Inv; how: string }[] = [];
/** True when a and b differ by exactly one substitution, insertion, deletion or adjacent swap. */
function oneEdit(a: string, b: string): boolean {
  if (!a || !b || a === b || Math.abs(a.length - b.length) > 1) return false;
  if (a.length === b.length) {
    const diff = [...a].map((c, i) => (c === b[i] ? -1 : i)).filter((i) => i >= 0);
    if (diff.length === 1) return true;
    return diff.length === 2 && diff[1] === diff[0] + 1 && a[diff[0]] === b[diff[1]] && a[diff[1]] === b[diff[0]];
  }
  const [s, t] = a.length < b.length ? [a, b] : [b, a];
  for (let i = 0; i < t.length; i++) if (t.slice(0, i) + t.slice(i + 1) === s) return true;
  return false;
}

for (const c of creditRows) {
  if (c.namedLoads.length === 1) {
    push(c.namedLoads[0], { kind: "bank-ref", amount: c.amountCents, date: c.date, cite: `${c.statement} ${c.statement.endsWith(".csv") ? "line" : "p."}${c.page}: ${c.description.slice(0, 140)}`, fam: c.fam?.key ?? null, creditIdx: c.idx });
    c.attribution = "REFERENCED";
  } else if (c.namedLoads.length > 1) {
    // One ACH naming several loads (CSF "Loads 113684 & 114812"): evidence for each, amount = the ACH total.
    // An ACH naming several loads (CSF "Loads 113684 & 114812"). When their faces foot to the
    // credit, each load is paid at its own face; when they do not, the ACH is a short/over-pay
    // across the set — flagged on every sibling, confirming none (gatekeep panel: $1,013.75 for
    // $1,025.00 of CSF invoices had been passing as cash-verified).
    const sum = c.namedLoads.reduce((s, i) => s + i.face, 0);
    const foots = sum === c.amountCents;
    for (const i of c.namedLoads) push(i, { kind: "bank-ref", amount: foots ? i.face : null, multiShort: !foots, date: c.date, cite: `${c.statement} ${c.statement.endsWith(".csv") ? "line" : "p."}${c.page} (names ${c.namedLoads.length} loads: ${money(c.amountCents)} credited vs ${money(sum)} invoiced): ${c.description.slice(0, 140)}`, fam: c.fam?.key ?? null, creditIdx: c.idx });
    c.attribution = foots ? "REFERENCED-MULTI (foots)" : `REFERENCED-MULTI (loads ${money(sum)} ≠ credit)`;
  }
}
for (const d of docs) {
  const cashNote = d.credits.length ? ` · cash landed ${d.credits.map((ix) => `${creditRows[ix].date} ${money(creditRows[ix].amountCents)} (${creditRows[ix].statement})`).join(", ")}` : "";
  const cf = crossByDoc.get(d.documentId);
  for (const l of d.lines) {
    const hits = resolve(l.claimedRef);
    if (!hits.length) {
      // The payer's ref matches none of our load numbers. Before calling the payment "for a load
      // we do not have", try the VIN the payer printed on the same row (whitespace removed —
      // Syngin splits a VIN "2T3K1RFV5NC2 02351"), then a one-edit typo of the ref, both ONLY
      // inside the document's own family. A hit is reported as a load-number mismatch to fix in
      // Haulspan; it confirms payment for that load only when exactly one load qualifies.
      const row = (cf?.rows.find((r) => r.ref === l.claimedRef)?.sourceRow ?? "").replace(/\s+/g, "").toUpperCase();
      const famInvs = invs.filter((i) => d.fam && i.fam?.key === d.fam.key);
      let alt = row ? famInvs.filter((i) => i.vin && i.vin.length === 17 && row.includes(i.vin)) : [];
      let how = "VIN on the payer's row";
      if (!alt.length) {
        // A one-character typo is a match ONLY when nothing contradicts it: if the payer's row
        // prints a VIN and the candidate carries a different VIN, the payer paid a load we do not
        // have (the MISSING-load case), not a typo of ours — and the amount must be the face.
        const ref = normalizeRef(l.claimedRef);
        const printed = (cf?.rows.find((r) => r.ref === l.claimedRef)?.sourceRow ?? "").toUpperCase();
        const rowVins = new Set(printed.match(/\b[A-HJ-NPR-Z0-9]{17}\b/g) ?? []);
        alt = famInvs.filter((i) => ref.length >= 7 && oneEdit(ref, normalizeRef(i.loadNumber))
          && l.amountCents === i.face
          && !(rowVins.size > 0 && i.vin && i.vin.length === 17 && !rowVins.has(i.vin)));
        how = "one-character difference between the payer's ref and our load number (same amount, no contradicting VIN)";
      }
      if (alt.length === 1) {
        refMismatch.push({ doc: d, line: l, inv: alt[0], how });
        push(alt[0], {
          kind: d.credits.length ? "remit+cash" : "remit", amount: l.amountCents, date: d.date,
          cite: `${d.date} "${d.subject.slice(0, 80)}" [${d.source}${d.gmMsgId ? ` gm:${d.gmMsgId}` : ""}] — payer ref ${l.claimedRef} ≠ our load number ${alt[0].loadNumber}; matched by ${how}${cashNote}`,
          fam: d.fam?.key ?? null, docKey: d.key, row: cf?.rows.find((r) => r.ref === l.claimedRef)?.sourceRow ?? null,
        });
      } else unmatchedRemit.push({ doc: d, line: l });
      continue;
    }
    // SPLIT ORDER: we store one broker order as sibling loads "N" + "N-1" (relay legs, a second
    // unit), the payer pays the ORDER on one line. When the line equals the siblings' summed
    // face exactly, it is evidence for each sibling at that sibling's own face — never otherwise.
    const group = splitGroup.get(normalizeRef(l.claimedRef)) ?? [];
    if (group.length > 1 && l.amountCents != null && group.every((g) => !d.fam || !g.fam || g.fam.key === d.fam.key)
      && group.reduce((s, g) => s + g.face, 0) === l.amountCents) {
      const row = cf?.rows.find((r) => r.ref === l.claimedRef)?.sourceRow ?? null;
      for (const g of group) {
        push(g, {
          kind: d.credits.length ? "remit+cash" : "remit", amount: g.face, date: d.date,
          cite: `${d.date} "${d.subject.slice(0, 80)}" from ${d.from.slice(0, 50)} [${d.source}${d.gmMsgId ? ` gm:${d.gmMsgId}` : ""}] — ONE line ${money(l.amountCents)} for split order ${l.claimedRef} = ${group.map((x) => `${x.loadNumber} ${money(x.face)}`).join(" + ")}${cashNote}`,
          fam: d.fam?.key ?? null, docKey: d.key, row,
        });
      }
      continue;
    }
    const inFamily = hits.filter((i) => !(d.fam && i.fam && d.fam.key !== i.fam.key));
    for (const i of hits.filter((x) => !inFamily.includes(x))) crossFamilyRemit.push({ doc: d, line: l, inv: i });
    if (inFamily.length > 1) {
      // ONE payment line resolving to SEVERAL of our loads (duplicate records such as
      // 386523 / 00386523) is evidence for none of them individually — record it, confirm nothing.
      ambiguousRemit.push({ doc: d, line: l, invs: inFamily });
      for (const i of inFamily) push(i, { kind: "remit", amount: null, date: d.date, cite: `AMBIGUOUS — ${d.date} "${d.subject.slice(0, 60)}" ref ${l.claimedRef} ${money(l.amountCents)} resolves to ${inFamily.length} loads (${inFamily.map((x) => x.loadNumber).join(", ")})`, fam: d.fam?.key ?? null, docKey: d.key });
      continue;
    }
    // FREE-TEXT is the least specific adapter and measurably misreads load OFFERS ("posted at
    // $575 … on load 16671327"), rate confirmations and auction sale invoices as payments. A
    // free-text line counts as evidence only when its document joined to a bank credit of the
    // same family; otherwise it is recorded amount-less (never confirming).
    const weakFreeText = l.parsedBy === "adapter:free-text" && !d.credits.length;
    for (const i of inFamily) {
      if (weakFreeText) {
        push(i, { kind: "remit", amount: null, date: d.date, cite: `free-text claim, no cash corroboration — ${d.date} "${d.subject.slice(0, 70)}" says ${money(l.amountCents)}`, fam: d.fam?.key ?? null, docKey: d.key });
        continue;
      }
      const row = cf?.rows.find((r) => r.ref === l.claimedRef)?.sourceRow ?? null;
      push(i, {
        kind: d.credits.length ? "remit+cash" : "remit", amount: l.amountCents, date: d.date,
        cite: `${d.date} "${d.subject.slice(0, 80)}" from ${d.from.slice(0, 50)} [${d.source}${d.gmMsgId ? ` gm:${d.gmMsgId}` : ""}]${cashNote}`,
        fam: d.fam?.key ?? null, docKey: d.key, row,
      });
    }
  }
}

// J4: amount-only, same family, date-plausible, unique among that family's OPEN invoices
const usedCredit = new Set<number>([...creditRows.filter((c) => c.namedLoads.length || c.docs.length).map((c) => c.idx)]);
for (const c of creditRows) {
  if (usedCredit.has(c.idx) || !c.fam || c.fam.kind !== "broker") continue;
  const cands = invs.filter((i) => isOpenAR(i) && i.fam?.key === c.fam!.key && i.face === c.amountCents
    && c.date >= (i.pickup ?? i.created) && (!i.delivered || dDays(c.date, i.delivered) <= 150));
  if (cands.length === 1) {
    push(cands[0], { kind: "bank-amount", amount: c.amountCents, date: c.date, cite: `${c.statement} ${c.statement.endsWith(".csv") ? "line" : "p."}${c.page}: ${c.description.slice(0, 120)} — amount equals this invoice and NO other open ${c.fam.key} invoice; nothing names the load`, fam: c.fam.key, creditIdx: c.idx });
    c.attribution = "AMOUNT-UNIQUE";
  } else if (cands.length > 1) c.attribution = `AMOUNT-MANY (${cands.length} open invoices share this amount)`;
}

// ------------------------------------------------------------------------------------ verdicts
type Verdict = "PAID-3WAY" | "PAID-CONFIRMED" | "SHORT/OVER" | "STRONG" | "NO-EVIDENCE";
interface OpenRow { inv: Inv; verdict: Verdict; best: Ev | null; evidence: Ev[]; ageDays: number | null }
const openRows: OpenRow[] = [];
for (const i of invs.filter(isOpenAR)) {
  const ev = evByInv.get(i) ?? [];
  const exact = ev.filter((e) => e.amount === i.face && e.kind !== "bank-amount");
  const threeWay = exact.find((e) => e.kind === "remit+cash") ?? (exact.some((e) => e.kind === "bank-ref") && exact.some((e) => e.kind === "remit") ? exact.find((e) => e.kind === "bank-ref") : undefined);
  const named = ev.filter((e) => e.kind !== "bank-amount");
  let verdict: Verdict = "NO-EVIDENCE";
  let best: Ev | null = null;
  if (threeWay) { verdict = "PAID-3WAY"; best = threeWay; }
  else if (exact.length) { verdict = "PAID-CONFIRMED"; best = exact.find((e) => e.kind === "bank-ref") ?? exact[0]; }
  else if (named.some((e) => e.amount != null && e.amount !== i.face)) { verdict = "SHORT/OVER"; best = named.find((e) => e.amount != null && e.amount !== i.face)!; }
  else if (ev.some((e) => e.kind === "bank-amount")) { verdict = "STRONG"; best = ev.find((e) => e.kind === "bank-amount")!; }
  else if (named.length) { verdict = "NO-EVIDENCE"; best = named[0]; } // named without an amount (ACERTUS confirmations)
  openRows.push({ inv: i, verdict, best, evidence: ev, ageDays: i.delivered ? dDays(bankTo, i.delivered) : null });
}

// Reverse check: every PAID invoice whose payment date falls inside the bank window.
type PaidVerdict = "CASH-VERIFIED" | "REMIT-ONLY" | "AMOUNT-MISMATCH" | "NO-LOAD-LEVEL-EVIDENCE";
interface PaidRow { inv: Inv; verdict: PaidVerdict; evidence: Ev[]; booked: number }
const paidRows: PaidRow[] = [];
for (const i of invs.filter((x) => x.status === "Paid" && x.paymentMethod !== "COD" && x.paidDate && x.paidDate >= bankFrom && x.paidDate <= bankTo)) {
  const ev = (evByInv.get(i) ?? []).filter((e) => e.kind !== "bank-amount");
  const booked = i.receipts.filter((r) => r.direction === "receipt").reduce((s, r) => s + r.amountCents, 0) || (i.paidAmount ?? i.face);
  let v: PaidVerdict = "NO-LOAD-LEVEL-EVIDENCE";
  if (ev.some((e) => (e.kind === "bank-ref" || e.kind === "remit+cash") && e.amount === booked)) v = "CASH-VERIFIED";
  else if (ev.some((e) => e.amount === booked)) v = "REMIT-ONLY";
  else if (ev.some((e) => (e.amount != null && e.amount !== booked) || e.multiShort)) v = "AMOUNT-MISMATCH";
  paidRows.push({ inv: i, verdict: v, evidence: ev, booked });
}

// Family cash reconciliation over the bank window.
interface FamSum { key: string; label: string; kind: string; cash: number; credits: number; creditsWithDoc: number; creditsNamed: number; booked: number; bookedLoads: number; remitted: number; open: number; openCount: number; confirmedOpen: number }
const fam = new Map<string, FamSum>();
const F = (k: string, label: string, kind: string) => fam.get(k) ?? fam.set(k, { key: k, label, kind, cash: 0, credits: 0, creditsWithDoc: 0, creditsNamed: 0, booked: 0, bookedLoads: 0, remitted: 0, open: 0, openCount: 0, confirmedOpen: 0 }).get(k)!;
for (const c of creditRows) {
  const s = F(c.fam?.key ?? "?UNMAPPED", c.fam?.label ?? `unmapped: ${c.payerLabel}`, c.fam?.kind ?? "unknown");
  s.cash += c.amountCents; s.credits++; if (c.docs.length) s.creditsWithDoc++; if (c.namedLoads.length) s.creditsNamed++;
}
for (const i of invs) {
  if (i.status !== "Paid" || i.paymentMethod === "COD" || !i.paidDate || i.paidDate < bankFrom || i.paidDate > bankTo) continue;
  const s = F(i.fam?.key ?? `?CUST:${i.customer}`, i.fam?.label ?? i.customer, i.fam?.kind ?? "unmapped-customer");
  s.booked += i.receipts.filter((r) => r.direction === "receipt").reduce((t, r) => t + r.amountCents, 0) || (i.paidAmount ?? i.face);
  s.bookedLoads++;
}
// Remitted = distinct payments the payers announced: one per bank credit a document joined to,
// else one per (family, amount, date) — Relay sends three notices for every payment and Cox an
// advice plus a letter, and neither is a second payment.
const remitSeen = new Set<string>();
for (const d of docs) {
  if (!d.fam || d.date < bankFrom || d.date > bankTo) continue;
  const k = d.credits.length ? `credit:${d.credits[0]}` : `${d.fam.key}|${d.lineSum}|${d.date}`;
  if (remitSeen.has(k)) continue;
  remitSeen.add(k);
  F(d.fam.key, d.fam.label, d.fam.kind).remitted += d.lineSum;
}
for (const r of openRows) {
  const s = F(r.inv.fam?.key ?? `?CUST:${r.inv.customer}`, r.inv.fam?.label ?? r.inv.customer, r.inv.fam?.kind ?? "unmapped-customer");
  s.open += r.inv.face; s.openCount++;
  if (r.verdict === "PAID-3WAY" || r.verdict === "PAID-CONFIRMED") s.confirmedOpen += r.inv.face;
}

// ------------------------------------------------------------------------------------ outputs
const ser = (i: Inv) => ({ loadId: i.loadId, finId: i.finId, loadNumber: i.loadNumber, orderId: i.orderId, vin: i.vin, customer: i.customer, family: i.fam?.key ?? null, face: i.face, invoiceStatus: i.status, loadStatus: i.loadStatus, paymentMethod: i.paymentMethod, delivered: i.delivered, pickup: i.pickup, paidAmount: i.paidAmount, paidDate: i.paidDate, paymentReference: i.paymentReference });
writeFileSync(`${outDir}/three-way.json`, JSON.stringify({
  window: { bankFrom, bankTo }, bookTakenAt: book.takenAt,
  open: openRows.map((r) => ({ ...ser(r.inv), verdict: r.verdict, ageDays: r.ageDays, best: r.best, evidence: r.evidence })),
  paid: paidRows.map((r) => ({ ...ser(r.inv), booked: r.booked, verdict: r.verdict, evidence: r.evidence })),
  credits: creditRows.map((c) => ({ idx: c.idx, date: c.date, amountCents: c.amountCents, family: c.fam?.key ?? null, kind: c.fam?.kind ?? "unknown", payerLabel: c.payerLabel, description: c.description, statement: c.statement, page: c.page, refs: c.refs, namedLoads: c.namedLoads.map((i) => i.loadNumber), docs: c.docs, attribution: c.attribution })),
  docs: docs.map((d) => ({ key: d.key, source: d.source, documentId: d.documentId, gmMsgId: d.gmMsgId, date: d.date, from: d.from, subject: d.subject, family: d.fam?.key ?? null, lineCount: d.lines.length, lineSum: d.lineSum, totals: d.totals, crossfoot: d.crossfoot, subjectRef: d.subjectRef, credits: d.credits })),
  families: [...fam.values()].sort((a, b) => b.cash - a.cash),
  unmatchedRemit: unmatchedRemit.map(({ doc, line }) => ({ date: doc.date, subject: doc.subject, from: doc.from, family: doc.fam?.key ?? null, ref: line.claimedRef, amount: line.amountCents, parsedBy: line.parsedBy })),
  refMismatch: refMismatch.map(({ doc, line, inv, how }) => ({ date: doc.date, subject: doc.subject, family: doc.fam?.key, ref: line.claimedRef, amount: line.amountCents, load: inv.loadNumber, finId: inv.finId, status: inv.status, face: inv.face, how })),
  ambiguousRemit: ambiguousRemit.map(({ doc, line, invs: xs }) => ({ date: doc.date, subject: doc.subject, family: doc.fam?.key, ref: line.claimedRef, amount: line.amountCents, loads: xs.map((i) => ({ loadNumber: i.loadNumber, status: i.status, face: i.face, delivered: i.delivered })) })),
  crossFamilyRemit: crossFamilyRemit.map(({ doc, line, inv }) => ({ date: doc.date, subject: doc.subject, docFamily: doc.fam?.key, ref: line.claimedRef, amount: line.amountCents, load: inv.loadNumber, loadFamily: inv.fam?.key, customer: inv.customer })),
}, null, 1));

const tally = <T extends string>(rows: { verdict: T }[], val: (r: { verdict: T }) => number) => {
  const m = new Map<T, { n: number; c: number }>();
  for (const r of rows) { const x = m.get(r.verdict) ?? { n: 0, c: 0 }; x.n++; x.c += val(r); m.set(r.verdict, x); }
  return m;
};
const md: string[] = [];
md.push(`# Three-way billing audit — Haulspan × bank × email\n`);
md.push(`Book snapshot ${book.takenAt} · bank ${bankFrom} → ${bankTo} (${credits.length} credits, ${money(credits.reduce((s, c) => s + c.amountCents, 0))}) · ${docs.length} remittance documents from ${emailFiles.length} corpora\n`);
md.push(`## Open receivables (${openRows.length}, ${money(openRows.reduce((s, r) => s + r.inv.face, 0))})\n`);
md.push(`| Verdict | Invoices | Amount |\n|---|---|---|`);
for (const [k, v] of tally(openRows, (r) => (r as OpenRow).inv.face)) md.push(`| ${k} | ${v.n} | ${money(v.c)} |`);
md.push(`\n## Paid invoices with a payment date inside the bank window (${paidRows.length})\n`);
md.push(`| Verdict | Invoices | Booked |\n|---|---|---|`);
for (const [k, v] of tally(paidRows, (r) => (r as PaidRow).booked)) md.push(`| ${k} | ${v.n} | ${money(v.c)} |`);
md.push(`\n## Families — cash landed vs booked paid vs remitted (bank window)\n`);
md.push(`| Family | Kind | Bank credits | Cash | w/ remittance | load-named | Booked paid (loads) | Remitted (email) | Cash − booked | Open | Open confirmed-paid |\n|---|---|---|---|---|---|---|---|---|---|---|`);
for (const s of [...fam.values()].sort((a, b) => b.cash + b.open - (a.cash + a.open))) {
  md.push(`| ${s.label} | ${s.kind} | ${s.credits} | ${money(s.cash)} | ${s.creditsWithDoc} | ${s.creditsNamed} | ${money(s.booked)} (${s.bookedLoads}) | ${money(s.remitted)} | ${money(s.cash - s.booked)} | ${money(s.open)} (${s.openCount}) | ${money(s.confirmedOpen)} |`);
}
md.push(`\n## Open invoices by verdict\n`);
for (const v of ["PAID-3WAY", "PAID-CONFIRMED", "SHORT/OVER", "STRONG", "NO-EVIDENCE"] as Verdict[]) {
  const rows = openRows.filter((r) => r.verdict === v).sort((a, b) => (a.inv.fam?.key ?? "").localeCompare(b.inv.fam?.key ?? "") || b.inv.face - a.inv.face);
  md.push(`### ${v} (${rows.length}, ${money(rows.reduce((s, r) => s + r.inv.face, 0))})\n`);
  md.push(`| Load | Customer | Status | Delivered | Face | Evidence amount | Evidence |\n|---|---|---|---|---|---|---|`);
  for (const r of rows) md.push(`| ${r.inv.loadNumber} | ${r.inv.customer.replace(/\|/g, "/")} | ${r.inv.status} | ${r.inv.delivered ?? "—"} | ${money(r.inv.face)} | ${money(r.best?.amount)} | ${(r.best?.cite ?? "").replace(/\|/g, "/")} |`);
  md.push("");
}
md.push(`## Remittance lines naming no load in Haulspan (${unmatchedRemit.length})\n`);
md.push(`| Date | Family | Ref | Amount | Subject |\n|---|---|---|---|---|`);
for (const u of unmatchedRemit) md.push(`| ${u.doc.date} | ${u.doc.fam?.key ?? "?"} | ${u.line.claimedRef} | ${money(u.line.amountCents)} | ${u.doc.subject.slice(0, 70).replace(/\|/g, "/")} |`);
md.push(`\n## Payer paid a load under a DIFFERENT number than Haulspan stores (${refMismatch.length}) — fix the load number\n`);
md.push(`| Payer ref | Our load | Customer | Our status | Face | Paid | How matched | Document |\n|---|---|---|---|---|---|---|---|`);
for (const x of refMismatch) md.push(`| ${x.line.claimedRef} | ${x.inv.loadNumber || "(blank)"} | ${x.inv.customer} | ${x.inv.status} | ${money(x.inv.face)} | ${money(x.line.amountCents)} | ${x.how} | ${x.doc.date} ${x.doc.subject.slice(0, 50).replace(/\|/g, "/")} |`);
md.push(`\n## One payment line, several of our loads — duplicate records (${ambiguousRemit.length})\n`);
for (const a of ambiguousRemit) md.push(`- ${a.doc.date} ${a.doc.fam?.key} "${a.doc.subject.slice(0, 60)}" ref ${a.line.claimedRef} ${money(a.line.amountCents)} → ${a.invs.map((i) => `${i.loadNumber} (${i.status}, ${money(i.face)}, delivered ${i.delivered})`).join(" · ")}`);
md.push(`\n## Paid invoices whose payer document names a DIFFERENT amount (${paidRows.filter((r) => r.verdict === "AMOUNT-MISMATCH").length})\n`);
md.push(`| Load | Customer | Booked | Paid date | Evidence amount | Evidence |\n|---|---|---|---|---|---|`);
for (const r of paidRows.filter((x) => x.verdict === "AMOUNT-MISMATCH")) {
  const e = r.evidence.find((x) => (x.amount != null && x.amount !== r.booked) || x.multiShort)!;
  md.push(`| ${r.inv.loadNumber} | ${r.inv.customer} | ${money(r.booked)} | ${r.inv.paidDate} | ${money(e.amount)} | ${e.cite.replace(/\|/g, "/").slice(0, 200)} |`);
}
md.push(`\n## Paid invoices with no load-level payment evidence, by family (${paidRows.filter((r) => r.verdict === "NO-LOAD-LEVEL-EVIDENCE").length})\n`);
const nl = new Map<string, PaidRow[]>();
for (const r of paidRows.filter((x) => x.verdict === "NO-LOAD-LEVEL-EVIDENCE")) { const k = r.inv.fam?.key ?? `?${r.inv.customer}`; nl.set(k, [...(nl.get(k) ?? []), r]); }
for (const [k, rows] of [...nl].sort((a, b) => b[1].length - a[1].length)) md.push(`- **${k}** ${rows.length} · ${money(rows.reduce((s, r) => s + r.booked, 0))}: ${rows.slice(0, 40).map((r) => `${r.inv.loadNumber}(${r.inv.paidDate})`).join(", ")}${rows.length > 40 ? " …" : ""}`);
md.push(`\n## Remittance lines resolving to ANOTHER family's load — ignored (${crossFamilyRemit.length})\n`);
for (const x of crossFamilyRemit) md.push(`- ${x.doc.date} ${x.doc.fam?.key} "${x.doc.subject.slice(0, 60)}" ref ${x.line.claimedRef} ${money(x.line.amountCents)} → load ${x.inv.loadNumber} (${x.inv.customer})`);
writeFileSync(`${outDir}/three-way.md`, md.join("\n"));
const t = tally(openRows, (r) => (r as OpenRow).inv.face);
console.error(`[three-way] open ${openRows.length}: ${[...t].map(([k, v]) => `${k} ${v.n}/${money(v.c)}`).join(" · ")}`);
const p = tally(paidRows, (r) => (r as PaidRow).booked);
console.error(`[three-way] paid-in-window ${paidRows.length}: ${[...p].map(([k, v]) => `${k} ${v.n}/${money(v.c)}`).join(" · ")}`);
console.error(`[three-way] docs ${docs.length} (${docs.filter((d) => d.credits.length).length} joined to a bank credit) · unmatched remit lines ${unmatchedRemit.length} · cross-family ${crossFamilyRemit.length}`);
