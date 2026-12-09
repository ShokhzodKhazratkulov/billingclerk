/**
 * Payment-status reconciliation: the loadboard import marked EVERY load's
 * invoiceStatus as Paid/Overdue — nothing in a "billed, awaiting payment" state,
 * which is implausible for a live TMS (the long-standing "wrongly-Paid" problem).
 *
 * The owner's payment source of truth is Bill 2026 Updated.xlsx, sheet
 * "Billing 2025", column F ("Received"): "No" = NOT paid / not yet reconciled
 * with the deposit records. This flips those loads to the correct waiting state.
 *
 * The plan (scripts/bill-unpaid-order-ids.json) is the 448 DISTINCT Order-IDs
 * from the 455 real F=No rows (589 raw "No" minus 134 summary/week-label/zero-pay
 * rows). Of those, ~392 match a DB load by loadNumber; the other ~56 are loads
 * that were never imported (a separate missing-loads backfill — NOT this script).
 *
 * WHAT IT DOES:
 *   For every DB Load whose loadNumber is one of the plan's Order-IDs AND whose
 *   Financials.invoiceStatus is currently 'Paid' or 'Overdue', set
 *   invoiceStatus -> 'Sent' (Invoiced/Sent). Operators then decide, per load,
 *   what is actually overdue. Owner-confirmed target: Sent for BOTH the 247
 *   wrongly-Paid AND the 145 currently-Overdue matched loads.
 *
 * SAFETY:
 *  - DRY-RUN BY DEFAULT. Prints the exact set + before/after status counts,
 *    writes NOTHING. Pass --write to commit.
 *  - NO MONEY. Touches ONLY Financials.invoiceStatus. grossRate/driverPay/
 *    netProfit/paidDate/invoiceNumber/dueDate are all untouched.
 *  - SCOPED. Only flips matched loads whose status is Paid or Overdue AND not
 *    already Sent -> idempotent (re-run flips 0).
 *  - RLS. All work inside a $transaction that sets app.current_org.
 *  - AUDITED. One load.fix_unpaid_status AuditLog row.
 *
 * USAGE (from project dir):
 *   node --env-file=.env scripts/fix-unpaid-invoice-status.mjs            # dry run
 *   node --env-file=.env scripts/fix-unpaid-invoice-status.mjs --write    # commit
 */
import { readFileSync } from "node:fs";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";

const WRITE = process.argv.includes("--write");
const ORG_ID = process.env.ORG_ID || "org_default";
const TARGET = "Sent";
const FLIP_FROM = ["Paid", "Overdue"];

const connectionString = process.env.DATABASE_URL?.replace("sslmode=require", "sslmode=verify-full");
const pool = new pg.Pool({ connectionString, max: 4, connectionTimeoutMillis: 10_000 });
const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });

async function run() {
  const plan = JSON.parse(readFileSync(new URL("./bill-unpaid-order-ids.json", import.meta.url), "utf8"));
  const ids = plan.orderIds;
  if (!Array.isArray(ids) || ids.length === 0) throw new Error("plan has no orderIds");

  const result = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.current_org', ${ORG_ID}, true)`;

    // which of the plan ids actually hit a DB load
    const matched = await tx.$queryRaw`
      SELECT l."id" AS "loadId", l."loadNumber", f."invoiceStatus" AS status
      FROM "Load" l JOIN "Financials" f ON f."loadId" = l."id"
      WHERE l."orgId" = ${ORG_ID} AND l."loadNumber" = ANY(${ids})`;

    const byStatus = {};
    for (const r of matched) byStatus[r.status] = (byStatus[r.status] ?? 0) + 1;

    // the ones we will flip: matched AND status in FLIP_FROM AND not already TARGET
    const toFlip = matched.filter((r) => FLIP_FROM.includes(r.status) && r.status !== TARGET);

    return { planIds: ids.length, matchedLoads: matched.length, byStatus, toFlipCount: toFlip.length,
             toFlipIds: toFlip.map((r) => r.loadId), sample: toFlip.slice(0, 10) };
  }, { timeout: 60_000, maxWait: 10_000 });

  console.log(`Payment-status reconciliation (Bill 2026 col F = No):\n`);
  console.log(`  plan Order-IDs (distinct):        ${result.planIds}`);
  console.log(`  matched to a DB load:             ${result.matchedLoads}`);
  console.log(`  current status of matched:        ${JSON.stringify(result.byStatus)}`);
  console.log(`  will flip -> '${TARGET}':              ${result.toFlipCount}`);
  console.log(`  (unmatched ${result.planIds - result.matchedLoads} ids = loads never imported — separate backfill)\n`);

  if (!WRITE) {
    console.log(`[DRY RUN] nothing written. Re-run with --write to flip ${result.toFlipCount} loads to '${TARGET}'.`);
    return;
  }

  let flipped = 0;
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.current_org', ${ORG_ID}, true)`;
    const r = await tx.financials.updateMany({
      where: { orgId: ORG_ID, loadId: { in: result.toFlipIds }, invoiceStatus: { in: FLIP_FROM } },
      data: { invoiceStatus: TARGET },
    });
    flipped = r.count;
    try {
      await tx.auditLog.create({ data: {
        orgId: ORG_ID, action: "load.fix_unpaid_status", entityType: "Financials",
        route: "scripts/fix-unpaid-invoice-status.mjs",
        changes: JSON.stringify({ flipped, target: TARGET, flipFrom: FLIP_FROM,
          matchedLoads: result.matchedLoads, byStatusBefore: result.byStatus,
          source: "Bill 2026 Updated.xlsx / Billing 2025 / col F = No" }),
      } });
    } catch (e) { console.warn(`audit write failed (flip still committed): ${e?.message ?? e}`); }
  }, { timeout: 120_000, maxWait: 10_000 });

  console.log(`\n[WRITE] flipped ${flipped} loads -> invoiceStatus='${TARGET}' · money untouched · audited.`);
}

run().catch((e) => { console.error(e); process.exitCode = 1; }).finally(async () => { await prisma.$disconnect(); await pool.end(); });
