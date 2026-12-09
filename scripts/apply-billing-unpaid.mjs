/**
 * Apply the billing ledger's UNPAID flag to the TMS.
 *
 * "Bill 2026 Updated.xlsx" is the authoritative billing/AR ledger. Column F
 * ("Received") = Yes/No; No = not yet paid. The loadboard import blanket-set every
 * imported load to invoiceStatus="Paid" — wrong for the loads the billing file says
 * are still OUTSTANDING. This flips those matched loads back to unpaid so AR shows
 * the real receivable.
 *
 * Match = Order ID (billing col B) → the load whose additionalNotes carries
 * "order <id>" (or loadNumber), normalized past sci-notation. Measured: 179 of the
 * 201 F=No rows match a TMS load; the 22 non-matches are mostly $0 "Total Bill this
 * week" summary rows (ignored).
 *
 * Per matched load: paidDate=null, dueDate = the billing Due Date (col E serial),
 * invoiceStatus = "Overdue" if dueDate < today else "Sent" (invoiced, awaiting pay).
 * grossRate/driverPay/netProfit are NOT touched (money split is unchanged).
 *
 * Dry-run by default; --write commits. RLS/GUC-scoped, audited.
 * USAGE: node --env-file=.env scripts/apply-billing-unpaid.mjs [--write]
 */
import { execSync } from "node:child_process";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";

const WRITE = process.argv.slice(2).includes("--write");
const ORG_ID = process.env.ORG_ID || "org_default";
const BILL = process.env.HOME + "/Downloads/Bill 2026 Updated.xlsx";

// ── xlsx read (deps-free, self-closing-cell-safe) ──
function entry(n) { try { return execSync(`unzip -p ${JSON.stringify(BILL)} ${JSON.stringify(n)}`, { maxBuffer: 1 << 30 }).toString("utf8"); } catch { return ""; } }
const ss = [];
for (const m of entry("xl/sharedStrings.xml").matchAll(/<si>([\s\S]*?)<\/si>/g)) {
  const p = [...m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((x) => x[1]);
  ss.push(p.join("").replace(/&amp;/g, "&").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)));
}
function parseBill(file) {
  const xml = entry(file);
  const colNum = (r) => { const c = r.match(/^[A-Z]+/)[0]; let n = 0; for (const ch of c) n = n * 26 + (ch.charCodeAt(0) - 64); return n - 1; };
  const rowNum = (r) => +r.match(/\d+$/)[0];
  const grid = {}; let maxR = 0;
  for (const cm of xml.matchAll(/<c r="([A-Z]+\d+)"(?:\s+[^>]*?\st="([^"]+)")?[^>]*?(?:\/>|>([\s\S]*?)<\/c>)/g)) {
    const [, ref, t, body = ""] = cm; const r = rowNum(ref), c = colNum(ref);
    let v = ""; const vM = body.match(/<v>([\s\S]*?)<\/v>/); const isM = body.match(/<is>[\s\S]*?<t[^>]*>([\s\S]*?)<\/t>/);
    if (t === "s" && vM) v = ss[+vM[1]] ?? ""; else if (isM) v = isM[1]; else if (vM) v = vM[1];
    (grid[r] ??= {})[c] = String(v); maxR = Math.max(maxR, r);
  }
  const rows = []; for (let r = 3; r <= maxR; r++) rows.push([0, 1, 2, 4, 5].map((c) => grid[r]?.[c] ?? "")); // A,B,C,E,F
  return rows;
}
const oid = (s) => { let v = String(s || "").trim(); if (/e/i.test(v)) { const n = Number(v); if (isFinite(n)) v = n.toLocaleString("fullwide", { useGrouping: false }); } return v.replace(/\.0+$/, "").replace(/\D/g, ""); };
const serialToDate = (n) => { const v = +n; if (!isFinite(v) || v < 20000 || v > 60000) return null; return new Date(Date.UTC(1899, 11, 30) + v * 86400000); };

const cs = process.env.DATABASE_URL?.replace("sslmode=require", "sslmode=verify-full");
const pool = new pg.Pool({ connectionString: cs, max: 4, connectionTimeoutMillis: 10_000 });
const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });

async function run() {
  const rows = parseBill("xl/worksheets/sheet1.xml").filter((r) => r[1]); // [company, orderId, amount, dueSerial, received]
  const unpaid = rows.filter((r) => (r[4] || "").trim().toLowerCase() === "no");

  const r = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.current_org', ${ORG_ID}, true)`;
    const loads = await tx.load.findMany({ where: { orgId: ORG_ID, contentHash: { startsWith: "lb_" } }, select: { id: true, loadNumber: true, additionalNotes: true, customerName: true, financials: { select: { id: true, invoiceStatus: true } } } });
    const byId = new Map();
    for (const l of loads) { const m = (l.additionalNotes || "").match(/order\s+([0-9.eE]+)/i); const id = oid(m ? m[1] : l.loadNumber); if (id.length >= 4) byId.set(id, l); }

    const today = new Date();
    const plan = [];
    for (const u of unpaid) {
      const id = oid(u[1]);
      const l = byId.get(id);
      if (!l || !l.financials) continue;
      const due = serialToDate(u[3]);
      const status = due && due < today ? "Overdue" : "Sent"; // past due → Overdue, else invoiced/awaiting
      plan.push({ finId: l.financials.id, loadId: l.id, broker: u[0], amt: u[2], due, status, from: l.financials.invoiceStatus });
    }

    console.log(`\nunpaid billing rows (F=No): ${unpaid.length}`);
    console.log(`matched to a TMS load: ${plan.length} → flipping Paid → unpaid`);
    const byNew = {}; for (const p of plan) byNew[p.status] = (byNew[p.status] || 0) + 1;
    console.log(`  new status split: ${JSON.stringify(byNew)}`);
    for (const p of plan.slice(0, 8)) console.log(`  ${p.broker} · $${p.amt} · due ${p.due ? p.due.toISOString().slice(0, 10) : "—"} · ${p.from} → ${p.status}`);

    if (!WRITE) { console.log(`\n[DRY RUN] nothing written. Re-run with --write.`); return { dryRun: true }; }

    let flipped = 0;
    for (const p of plan) {
      await tx.financials.update({ where: { id: p.finId }, data: { invoiceStatus: p.status, paidDate: null, dueDate: p.due ?? undefined } });
      flipped += 1;
    }
    await tx.auditLog.create({ data: { orgId: ORG_ID, action: "financials.apply_billing_unpaid", entityType: "Financials", route: "scripts/apply-billing-unpaid.mjs", changes: JSON.stringify({ flipped, source: "Bill 2026 Updated.xlsx" }) } });
    return { dryRun: false, flipped };
  }, { timeout: 120_000, maxWait: 10_000 });

  if (!r.dryRun) console.log(`\n[WRITE] flipped ${r.flipped} loads Paid → unpaid (dueDate set, paidDate cleared) · audited.`);
}

run().catch((e) => { console.error(e); process.exitCode = 1; }).finally(async () => { await prisma.$disconnect(); await pool.end(); });
