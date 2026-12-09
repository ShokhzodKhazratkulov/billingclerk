/**
 * READ-ONLY cross-check: friend's Billing xlsx (flat AR ledger) vs the TMS DB.
 * The bill sheet is one row per invoiced load:
 *   c0 Company(broker) · c1 Order ID · c2 Pay/Bill Amount($) · c3 Driver ·
 *   c4 Due Date(serial) · c5 Received(Yes=paid / blank/No=unpaid) · c6 Notes
 * Join to DB by ORDER ID (loadboard import stored it in Load.additionalNotes as
 * "order <id>"; Ready's big ids are sci-notation "1.03..E10" on BOTH sides).
 *
 * Reports, per matched order:
 *   • STATUS mismatch  — sheet paid/unpaid  vs  DB Financials.invoiceStatus
 *   • AMOUNT mismatch  — sheet Pay Amount   vs  DB grossRate
 *   • DUE-DATE mismatch— sheet due serial   vs  DB dueDate
 * Plus: orders in sheet with NO DB match, and DB lb_ loads with an order id NOT
 * in the sheet. Writes NOTHING.
 *
 *   node --env-file=.env scripts/diff-billing-doc.mjs "<Bill.xlsx>"
 */
import { execSync } from "node:child_process";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";

const FILE = process.argv.slice(2).find((a) => !a.startsWith("--"))?.replace(/^~/, process.env.HOME);
const ORG_ID = process.env.ORG_ID || "org_default";
if (!FILE) { console.error('usage: node --env-file=.env scripts/diff-billing-doc.mjs "<Bill.xlsx>"'); process.exit(1); }

function entry(name) { try { return execSync(`unzip -p ${JSON.stringify(FILE)} ${JSON.stringify(name)}`, { maxBuffer: 1 << 30 }).toString("utf8"); } catch { return ""; } }
const ss = [];
for (const m of entry("xl/sharedStrings.xml").matchAll(/<si>([\s\S]*?)<\/si>/g)) {
  const parts = [...m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((x) => x[1]);
  ss.push(parts.join("").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16))));
}
function sheetFileByName(want) {
  const wb = entry("xl/workbook.xml"); const rels = entry("xl/_rels/workbook.xml.rels");
  const relMap = {}; for (const m of rels.matchAll(/Id="([^"]+)"[^>]*Target="([^"]+)"/g)) relMap[m[1]] = m[2].replace(/^\/?xl\//, "");
  for (const m of wb.matchAll(/<sheet [^>]*name="([^"]*)"[^>]*r:id="([^"]*)"/g)) if (m[1] === want) return "xl/" + relMap[m[2]];
  return null;
}
function parseSheet(file) {
  const xml = entry(file); if (!xml) return [];
  const colNum = (ref) => { const c = ref.match(/^[A-Z]+/)[0]; let n = 0; for (const ch of c) n = n * 26 + (ch.charCodeAt(0) - 64); return n - 1; };
  const rowNum = (ref) => +ref.match(/\d+$/)[0];
  const grid = {}; let maxC = 0, maxR = 0;
  for (const cm of xml.matchAll(/<c r="([A-Z]+\d+)"(?:\s+[^>]*?\st="([^"]+)")?[^>]*?(?:\/>|>([\s\S]*?)<\/c>)/g)) {
    const [, ref, t, body = ""] = cm; const r = rowNum(ref), c = colNum(ref);
    let v = ""; const vM = body.match(/<v>([\s\S]*?)<\/v>/); const isM = body.match(/<is>[\s\S]*?<t[^>]*>([\s\S]*?)<\/t>/);
    if (t === "s" && vM) v = ss[+vM[1]] ?? ""; else if (isM) v = isM[1]; else if (vM) v = vM[1];
    (grid[r] ??= {})[c] = String(v); maxC = Math.max(maxC, c); maxR = Math.max(maxR, r);
  }
  const rows = []; for (let r = 1; r <= maxR; r++) { const a = []; for (let c = 0; c <= maxC; c++) a.push(grid[r]?.[c] ?? ""); rows.push(a); }
  return rows;
}
const serialToDate = (n) => { const v = +n; if (!isFinite(v) || v < 20000 || v > 60000) return null; return new Date(Date.UTC(1899, 11, 30) + v * 86400000).toISOString().slice(0, 10); };
const money = (c) => "$" + (c / 100).toFixed(2);
const isNum = (s) => s !== "" && s != null && isFinite(+String(s).replace(/[,$]/g, ""));
// Negative amounts are real rows (credits/chargebacks) — they must flow into the
// sheet totals, not null out and silently vanish from the reconciliation.
const toCents = (d) => { const n = +String(d).replace(/[,$]/g, ""); if (!isFinite(n)) return null; return Math.round(n * 100); };

// Order-id normalizer: both sides carry Ready's ids as sci-notation "1.0333243214E10".
// Expand to a plain integer string; strip trailing ".0"; lowercase alnum-only for
// alpha ids (TTT1661, R2019858). Empty → null (can't join).
function normOrderId(raw) {
  let s = String(raw ?? "").trim();
  if (!s) return null;
  s = s.replace(/^order\s+/i, "").replace(/^ref\s+/i, "").trim();
  // scientific notation → integer
  if (/^\d+(\.\d+)?[eE]\+?\d+$/.test(s)) { const n = Number(s); if (isFinite(n)) s = n.toLocaleString("en-US", { useGrouping: false, maximumFractionDigits: 0 }); }
  s = s.replace(/\.0+$/, "");
  return s.toLowerCase().replace(/[^a-z0-9]/g, "") || null;
}
// pull an order id out of a DB load's additionalNotes ("Bill via X · order 324706")
function orderIdFromNotes(notes) {
  const m = String(notes || "").match(/order\s+([^\s·]+)/i) || String(notes || "").match(/ref\s+([^\s·]+)/i);
  return m ? normOrderId(m[1]) : null;
}
const paidFromReceived = (cell) => /^y(es)?$/i.test(String(cell || "").trim()); // Yes → paid; blank/No/anything else → unpaid

const connectionString = process.env.DATABASE_URL?.replace("sslmode=require", "sslmode=verify-full");
const pool = new pg.Pool({ connectionString, max: 4, connectionTimeoutMillis: 10_000 });
const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });

async function run() {
  const file = sheetFileByName("Billing 2025");
  if (!file) { console.error("sheet 'Billing 2025' not found"); process.exit(1); }
  const rows = parseSheet(file);

  // 1) parse real bill rows (need Company c0 + Order id c1 + numeric amount c2)
  const bill = []; let skipped = 0;
  const dupIds = new Map();
  for (let r = 2; r < rows.length; r++) { // r0 totals, r1 header
    const row = rows[r]; const company = (row[0] || "").trim(); const oid = normOrderId(row[1]);
    if (!company || !oid || !isNum(row[2])) { if (company || row[1] || row[2]) skipped++; continue; }
    const rec = { oid, company, cents: toCents(row[2]), driver: (row[3] || "").trim(), due: serialToDate(row[4]), paid: paidFromReceived(row[5]), notes: (row[6] || "").trim() };
    bill.push(rec);
    dupIds.set(oid, (dupIds.get(oid) || 0) + 1);
  }
  const billByOid = new Map();
  for (const b of bill) if (!billByOid.has(b.oid)) billByOid.set(b.oid, b); // first wins on dup id

  // sheet-side totals (its own truth)
  const sheetUnpaid = bill.filter((b) => !b.paid).reduce((s, b) => s + b.cents, 0);
  const sheetTotal = bill.reduce((s, b) => s + b.cents, 0);

  // 2) DB loads with an order id in notes → map by normalized order id
  const dbLoads = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.current_org', ${ORG_ID}, true)`;
    return tx.load.findMany({ where: { orgId: ORG_ID }, select: { id: true, customerName: true, additionalNotes: true, financials: { select: { grossRate: true, invoiceStatus: true, paidDate: true, dueDate: true } } } });
  });
  const dbByOid = new Map();
  let dbWithOid = 0;
  for (const l of dbLoads) { const oid = orderIdFromNotes(l.additionalNotes); if (!oid) continue; dbWithOid++; if (!dbByOid.has(oid)) dbByOid.set(oid, l); }

  // 3) classify
  const statusMismatch = [], amountMismatch = [], dueMismatch = [], noDbMatch = [], matched = [];
  for (const b of billByOid.values()) {
    const l = dbByOid.get(b.oid);
    if (!l) { noDbMatch.push(b); continue; }
    matched.push(b);
    const dbPaid = /paid/i.test(l.financials?.invoiceStatus || "");
    if (dbPaid !== b.paid) statusMismatch.push({ b, l, dbStatus: l.financials?.invoiceStatus });
    if (b.cents != null && l.financials?.grossRate != null && b.cents !== l.financials.grossRate) amountMismatch.push({ b, l });
    const dbDue = l.financials?.dueDate?.toISOString().slice(0, 10) || null;
    if (b.due && dbDue && b.due !== dbDue) dueMismatch.push({ b, l, dbDue });
  }
  const dbOidSet = new Set([...dbByOid.keys()]);
  const notInSheet = [...dbByOid.entries()].filter(([oid]) => !billByOid.has(oid));

  // 4) report
  console.log(`\nBILLING CROSS-CHECK  "${FILE.split("/").pop()}"  vs  TMS DB (org=${ORG_ID})  [READ-ONLY]\n`);
  console.log(`sheet 'Billing 2025': ${bill.length} real bill rows (${skipped} non-data rows skipped, ${[...dupIds.values()].filter((n) => n > 1).length} dup order-ids)`);
  console.log(`  sheet says:  total billed ${money(sheetTotal)} · unpaid ${money(sheetUnpaid)} · paid ${money(sheetTotal - sheetUnpaid)}`);
  console.log(`DB: ${dbLoads.length} loads (${dbWithOid} carry an order id → ${dbByOid.size} distinct)\n`);
  console.log(`JOIN by order id:`);
  console.log(`  ✓ matched (sheet order id found in DB): ${matched.length}`);
  console.log(`  ⚠ STATUS differs (paid vs unpaid):        ${statusMismatch.length}`);
  console.log(`  ⚠ AMOUNT differs (bill $ vs DB gross):     ${amountMismatch.length}`);
  console.log(`  ⚠ DUE DATE differs:                        ${dueMismatch.length}`);
  console.log(`  ? in sheet, NO DB match:                   ${noDbMatch.length}`);
  console.log(`  ? in DB, NOT in sheet:                     ${notInSheet.length}\n`);

  const show = (arr, n = 40) => arr.slice(0, n);
  if (statusMismatch.length) {
    console.log("── STATUS MISMATCH (friend's Received ≠ our invoiceStatus) ──");
    for (const { b, dbStatus } of show(statusMismatch)) console.log(`  ord ${b.oid.padEnd(12)} ${b.company.slice(0, 20).padEnd(20)} ${money(b.cents)}  sheet=${b.paid ? "PAID" : "UNPAID"}  DB=${dbStatus}${b.notes ? `  «${b.notes.slice(0, 30)}»` : ""}`);
    if (statusMismatch.length > 40) console.log(`  … +${statusMismatch.length - 40} more`);
    console.log("");
  }
  if (amountMismatch.length) {
    console.log("── AMOUNT MISMATCH (sheet Pay Amount ≠ DB grossRate) ──");
    for (const { b, l } of show(amountMismatch)) console.log(`  ord ${b.oid.padEnd(12)} ${b.company.slice(0, 20).padEnd(20)} sheet ${money(b.cents)} → DB ${money(l.financials.grossRate)}  (Δ ${money(b.cents - l.financials.grossRate)})`);
    if (amountMismatch.length > 40) console.log(`  … +${amountMismatch.length - 40} more`);
    console.log("");
  }
  if (dueMismatch.length) {
    console.log("── DUE-DATE MISMATCH ──");
    for (const { b, dbDue } of show(dueMismatch, 20)) console.log(`  ord ${b.oid.padEnd(12)} ${b.company.slice(0, 20).padEnd(20)} sheet ${b.due} → DB ${dbDue}`);
    if (dueMismatch.length > 20) console.log(`  … +${dueMismatch.length - 20} more`);
    console.log("");
  }
  if (noDbMatch.length) {
    console.log("── IN SHEET, NO DB MATCH (order id not found among our loads) ──");
    for (const b of show(noDbMatch, 25)) console.log(`  ord ${b.oid.padEnd(12)} ${b.company.slice(0, 22).padEnd(22)} ${money(b.cents)} ${b.driver} due ${b.due || "—"} ${b.paid ? "PAID" : "UNPAID"}`);
    if (noDbMatch.length > 25) console.log(`  … +${noDbMatch.length - 25} more`);
    console.log("");
  }
  console.log(`[READ-ONLY] nothing written.`);
}

run().catch((e) => { console.error(e); process.exitCode = 1; }).finally(async () => { await prisma.$disconnect(); await pool.end(); });
