/**
 * Item-1 follow-up: insert the ONE missing Seaford DE -> Hatfield PA $350 Ready
 * Logistics load in week 03-09 ("39-315"). Deleting the phantom Beacon $387.50
 * (fix-week-amount-discrepancies.mjs) uncovered that the DB has 21 of these while
 * the loadboard has 22 — one $350 load was never imported. Adding it makes week
 * 03-09 reconcile to the loadboard ($19,905).
 *
 * The cars in this cluster are identical (same route/price/broker/term); the DB
 * stores them with loadNumber=null (multi-car convention). So we insert one more
 * matching row, mirroring an existing sibling's shape exactly, with a loadboard
 * Order-ID (10555954672, verified UNUSED) preserved in additionalNotes and
 * loadNumber=null (avoids the UNIQUE(orgId,loadNumber) + stays consistent).
 *
 * MONEY via settle() (30% company margin): $350 -> driverPay $245 / netProfit $105
 * (matches the existing siblings exactly).
 *
 * SAFETY: dry-run default; --write to commit. IDEMPOTENT via contentHash
 * (lb_<id>) — a UNIQUE(orgId,contentHash) means a re-run inserts 0. Pre-flight
 * asserts the DB currently has exactly 21 Seaford $350 that week (won't over-add).
 * RLS. Audited (load.backfill_seaford_350).
 *
 * USAGE:
 *   node --env-file=.env scripts/backfill-seaford-350.mjs           # dry run
 *   node --env-file=.env scripts/backfill-seaford-350.mjs --write   # commit
 */
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { createHash } from "node:crypto";

const WRITE = process.argv.includes("--write");
const ORG_ID = process.env.ORG_ID || "org_default";

// settle() — identical to src/lib/money.ts (see fix-week-amount-discrepancies.mjs note).
function settle(grossCents, marginPercent) {
  if (!Number.isFinite(grossCents) || grossCents < 0) throw new Error(`settle: bad gross ${grossCents}`);
  const netProfit = Math.round(grossCents * (marginPercent / 100));
  return { grossRate: grossCents, driverPay: grossCents - netProfit, netProfit };
}

const LB_ID = "10555954672"; // one of the 22 loadboard Seaford $350 ids, verified UNUSED in DB
const GROSS = 35000;         // $350.00
const s = settle(GROSS, 30); // pay 24500 / net 10500

const cs = process.env.DATABASE_URL?.replace("sslmode=require", "sslmode=verify-full");
const pool = new pg.Pool({ connectionString: cs, max: 4, connectionTimeoutMillis: 10_000 });
const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });

async function run() {
  const contentHash = "lb_" + createHash("sha256").update(`${ORG_ID}|${LB_ID}|seaford-hatfield|350`).digest("hex").slice(0, 32);

  const pre = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.current_org', ${ORG_ID}, true)`;
    const count = await tx.$queryRaw`
      SELECT COUNT(*)::int c FROM "Load" l JOIN "Financials" f ON f."loadId"=l."id"
      WHERE l."orgId"=${ORG_ID} AND f."grossRate"=${GROSS} AND l."origin" ILIKE 'Seaford%' AND l."destination" ILIKE 'Hatfield%'
        AND l."pickupDate" >= ${new Date("2026-03-09")} AND l."pickupDate" <= ${new Date("2026-03-15T23:59:59Z")}`;
    // mirror an existing sibling's relational fields
    const sib = await tx.load.findFirst({
      where: { orgId: ORG_ID, origin: { startsWith: "Seaford" }, destination: { startsWith: "Hatfield" },
        pickupDate: { gte: new Date("2026-03-09"), lte: new Date("2026-03-15T23:59:59Z") }, financials: { grossRate: GROSS } },
      select: { customerName: true, customerId: true, driverAssigned: true, driverId: true, pickupDate: true, dates: true,
        paymentTerms: true, status: true },
    });
    const exists = await tx.load.count({ where: { orgId: ORG_ID, contentHash } });
    return { count: count[0].c, sib, exists };
  }, { timeout: 60_000 });

  console.log(`Missing Seaford $350 backfill (wk 03-09):`);
  console.log(`  DB Seaford $350 this week: ${pre.count} (loadboard has 22)`);
  console.log(`  contentHash: ${contentHash}  already present: ${pre.exists}`);
  console.log(`  settle $350 @30%: pay $${(s.driverPay/100).toFixed(2)} / net $${(s.netProfit/100).toFixed(2)}`);
  if (pre.sib) console.log(`  mirror sibling: ${pre.sib.customerName} · ${pre.sib.driverAssigned} · pickup ${pre.sib.pickupDate?.toISOString?.().slice(0,10)}`);

  if (pre.count !== 21) console.log(`  ⚠ expected 21 existing, found ${pre.count} — check before writing.`);
  if (pre.exists) console.log(`  already inserted (idempotent no-op).`);

  if (!WRITE) { console.log(`\n[DRY RUN] nothing written. Re-run with --write.`); return; }
  if (pre.exists) { console.log(`\n[WRITE] contentHash already present — 0 inserted.`); return; }
  if (pre.count !== 21) throw new Error(`abort: expected 21 existing Seaford $350, found ${pre.count}`);

  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.current_org', ${ORG_ID}, true)`;
    const sib = pre.sib;
    const load = await tx.load.create({ data: {
      orgId: ORG_ID, status: sib?.status ?? "Delivered",
      origin: "Seaford, DE", destination: "Hatfield, PA", vehicleInfo: "Chrysler",
      customerName: sib?.customerName ?? "Ready Logistics", customerId: sib?.customerId ?? null,
      driverAssigned: sib?.driverAssigned ?? "Shako", driverId: sib?.driverId ?? null,
      paymentTerms: sib?.paymentTerms ?? "Bill/Ready",
      loadNumber: null, // multi-car cluster convention; id lives in notes
      contentHash,
      pickupDate: sib?.pickupDate ?? new Date("2026-03-11"), dates: sib?.dates ?? "2026-03-11",
      additionalNotes: `Bill via Ready · order ${LB_ID} · backfill: dropped by original import (Seaford $350, wk 03-09)`,
    }, select: { id: true } });
    await tx.financials.create({ data: {
      orgId: ORG_ID, loadId: load.id, grossRate: s.grossRate, driverPay: s.driverPay, netProfit: s.netProfit,
      invoiceStatus: "Paid", // matches its 03-09 Ready siblings
    } });
    try {
      await tx.auditLog.create({ data: { orgId: ORG_ID, action: "load.backfill_seaford_350", entityType: "Load",
        route: "scripts/backfill-seaford-350.mjs",
        changes: JSON.stringify({ loadId: load.id, lbId: LB_ID, gross: GROSS, settle: s, week: "39-315",
          reason: "phantom-delete uncovered DB 21 vs loadboard 22 Seaford $350" }) } });
    } catch (e) { console.warn(`audit write failed (insert still committed): ${e?.message ?? e}`); }
    console.log(`\n[WRITE] inserted load ${load.id} · $350 Seaford->Hatfield · settle pay $245/net $105 · audited.`);
  }, { timeout: 120_000, maxWait: 10_000 });
}
run().catch((e) => { console.error(e); process.exitCode = 1; }).finally(async () => { await prisma.$disconnect(); await pool.end(); });
