/**
 * Read-only audit: what did the loadboard import ACTUALLY land in prod?
 * Mirrors the DB section of scripts/import-loadboard.mjs (PrismaClient + PrismaPg
 * + pg, sslmode=verify-full, app.current_org GUC inside a $transaction for RLS).
 * Selects loads whose contentHash starts with the import marker "lb_".
 *
 *   node --env-file=.env scripts/query-loadboard-landed.mjs
 */
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";

const ORG_ID = process.env.ORG_ID || "org_default";
const connectionString = process.env.DATABASE_URL?.replace("sslmode=require", "sslmode=verify-full");
const pool = new pg.Pool({ connectionString, max: 4, connectionTimeoutMillis: 10_000 });
const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });

const d = (cents) => (cents / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });

async function run() {
  const loads = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.current_org', ${ORG_ID}, true)`;
    return tx.load.findMany({
      where: { orgId: ORG_ID, contentHash: { startsWith: "lb_" } },
      select: {
        id: true,
        customerName: true,
        pickupDate: true,
        driverId: true,
        driver: { select: { name: true } },
        financials: { select: { grossRate: true, driverPay: true, netProfit: true } },
      },
    });
  });

  // (1) total count
  const total = loads.length;

  // (2)(3) sums
  let sumGross = 0, sumDriverPay = 0, sumNet = 0, noFin = 0;
  for (const l of loads) {
    if (!l.financials) { noFin++; continue; }
    sumGross += l.financials.grossRate;
    sumDriverPay += l.financials.driverPay;
    sumNet += l.financials.netProfit;
  }

  // (4) per-driver count + gross $
  const perDriver = new Map(); // key -> { name, count, gross }
  for (const l of loads) {
    const key = l.driverId ?? "__none__";
    const name = l.driver?.name ?? (l.driverId ? `(driver ${l.driverId})` : "(no driver)");
    const e = perDriver.get(key) ?? { name, count: 0, gross: 0 };
    e.count++;
    e.gross += l.financials?.grossRate ?? 0;
    perDriver.set(key, e);
  }

  // (5) count by pickupDate year-month
  const byMonth = new Map();
  let nullPickup = 0;
  let minP = null, maxP = null;
  for (const l of loads) {
    if (!l.pickupDate) { nullPickup++; continue; }
    const iso = l.pickupDate.toISOString();
    const ym = iso.slice(0, 7);
    byMonth.set(ym, (byMonth.get(ym) ?? 0) + 1);
    if (minP === null || l.pickupDate < minP) minP = l.pickupDate;
    if (maxP === null || l.pickupDate > maxP) maxP = l.pickupDate;
  }

  // (8) distinct broker
  const brokers = new Set(loads.map((l) => l.customerName));

  // ── report ──
  console.log(`\n=== LOADBOARD IMPORT — WHAT ACTUALLY LANDED (org=${ORG_ID}, contentHash LIKE 'lb_%') ===\n`);
  console.log(`(1) Total loads:              ${total}`);
  if (noFin) console.log(`    loads missing Financials:  ${noFin}`);
  console.log(`(2) Sum grossRate:            ${d(sumGross)}  (${sumGross} cents)`);
  console.log(`(3) Sum driverPay:            ${d(sumDriverPay)}  (${sumDriverPay} cents)`);
  console.log(`    Sum netProfit:            ${d(sumNet)}  (${sumNet} cents)`);

  console.log(`\n(4) Per-driver (count | gross $):`);
  const drv = [...perDriver.values()].sort((a, b) => b.gross - a.gross);
  for (const e of drv) console.log(`    ${String(e.count).padStart(4)}  ${d(e.gross).padStart(14)}  ${e.name}`);

  console.log(`\n(5) Count by pickupDate year-month:`);
  for (const ym of [...byMonth.keys()].sort()) console.log(`    ${ym}  ${byMonth.get(ym)}`);

  console.log(`\n(6) pickupDate min: ${minP ? minP.toISOString().slice(0, 10) : "n/a"}   max: ${maxP ? maxP.toISOString().slice(0, 10) : "n/a"}`);
  console.log(`(7) loads with NULL pickupDate: ${nullPickup}`);
  console.log(`(8) distinct brokers (customerName): ${brokers.size}`);
  console.log("");
}

run().catch((e) => { console.error(e); process.exitCode = 1; }).finally(async () => { await prisma.$disconnect(); await pool.end(); });
