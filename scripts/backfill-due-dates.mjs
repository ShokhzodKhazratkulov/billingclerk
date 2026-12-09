/**
 * Backfill dueDate on the unpaid loadboard loads so AR AGING works.
 *
 * The billing-unpaid flip set invoiceStatus="Sent" + dueDate=null (the billing
 * file's unpaid rows had blank due dates). With no dueDate, every unpaid load is
 * forced into the "current" aging bucket — the 31-60/61-90/90+ overdue buckets stay
 * empty even though these loads are months old. This computes a real dueDate from
 * the load's deliveryDate + the broker's payment terms, then marks it Overdue when
 * that date is already past.
 *
 * dueDate = deliveryDate + N days, where N is parsed from the terms string
 * ("2 business days after bol", "15 business days after delivery"). Business days
 * approximated as calendar days * 7/5 (rounded) so a "2 business day" term ~= 3
 * calendar days. Falls back to Net-30 (30 days) when terms are missing/unparseable.
 * invoiceStatus: Overdue if dueDate < today, else Sent.
 *
 * Scope: only invoiceStatus="Sent" loads with a null dueDate + a deliveryDate.
 * Dry-run by default; --write commits. RLS/GUC-scoped, audited.
 * USAGE: node --env-file=.env scripts/backfill-due-dates.mjs [--write]
 */
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";

const WRITE = process.argv.slice(2).includes("--write");
const ORG_ID = process.env.ORG_ID || "org_default";
const cs = process.env.DATABASE_URL?.replace("sslmode=require", "sslmode=verify-full");
const pool = new pg.Pool({ connectionString: cs, max: 4, connectionTimeoutMillis: 10_000 });
const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });

// Parse "N business days after bol" → N calendar days (business ≈ *7/5). Default 30.
function termDays(terms) {
  const s = String(terms || "").toLowerCase();
  const m = s.match(/(\d+)\s*business\s*day/);
  if (m) return Math.round(+m[1] * 7 / 5);
  const net = s.match(/net\s*(\d+)/);
  if (net) return +net[1];
  const plain = s.match(/(\d+)\s*day/);
  if (plain) return +plain[1];
  return 30; // Net-30 fallback
}

async function run() {
  const r = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.current_org', ${ORG_ID}, true)`;
    const loads = await tx.load.findMany({
      where: { orgId: ORG_ID, financials: { invoiceStatus: "Sent", dueDate: null }, NOT: { deliveryDate: null } },
      select: { id: true, deliveryDate: true, paymentTerms: true, customer: { select: { paymentTerms: true } }, financials: { select: { id: true } } },
    });

    const today = new Date();
    let overdue = 0, sent = 0;
    const plan = loads.map((l) => {
      const days = termDays(l.paymentTerms || l.customer?.paymentTerms);
      const due = new Date(l.deliveryDate); due.setUTCDate(due.getUTCDate() + days);
      const status = due < today ? "Overdue" : "Sent";
      if (status === "Overdue") overdue += 1; else sent += 1;
      return { finId: l.financials.id, due, status };
    });

    console.log(`\nunpaid loads with null dueDate + deliveryDate: ${loads.length}`);
    console.log(`  → after computing due = delivery + terms: Overdue=${overdue}, Sent(not-yet-due)=${sent}`);
    for (const x of plan.slice(0, 6)) console.log(`  due ${x.due.toISOString().slice(0, 10)} → ${x.status}`);

    if (!WRITE) { console.log(`\n[DRY RUN] nothing written. Re-run with --write.`); return { dryRun: true }; }

    let set = 0;
    for (const x of plan) { await tx.financials.update({ where: { id: x.finId }, data: { dueDate: x.due, invoiceStatus: x.status } }); set += 1; }
    await tx.auditLog.create({ data: { orgId: ORG_ID, action: "financials.backfill_due_dates", entityType: "Financials", route: "scripts/backfill-due-dates.mjs", changes: JSON.stringify({ set, overdue, sent }) } });
    return { dryRun: false, set, overdue, sent };
  }, { timeout: 120_000, maxWait: 10_000 });

  if (!r.dryRun) console.log(`\n[WRITE] set dueDate on ${r.set} loads · ${r.overdue} now Overdue · ${r.sent} not-yet-due · audited.`);
}

run().catch((e) => { console.error(e); process.exitCode = 1; }).finally(async () => { await prisma.$disconnect(); await pool.end(); });
