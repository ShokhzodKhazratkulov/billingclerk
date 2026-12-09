/**
 * P1 smoke-test seed data — TEMPORARY rows for the founder's post-merge walkthrough.
 *
 * Seeds 4 clearly-marked loads (loadNumber SMOKE-1..4, broker "SMOKE TEST BROKER")
 * assigned to the driver whose name matches "Umid":
 *   SMOKE-1, SMOKE-2  Delivered + Pending  → bulk invoice + delivered-not-billed chip
 *   SMOKE-3           InTransit            → bulk-invoice eligibility skip + TMA deliver ping
 *   SMOKE-4           Delivered + needsReview=true → review queue card/filter/alert/confirm
 *
 * Idempotent: a SMOKE-n loadNumber that already exists in the org is skipped.
 * Dry-run by default; --write commits. --cleanup deletes everything this script
 * seeded (children first), and removes the smoke broker if no other loads use it.
 * RLS/GUC-scoped like every script in this directory.
 *
 * USAGE: node --env-file=.env.seed scripts/seed-smoke-p1.mjs [--write|--cleanup --write]
 */
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";

const WRITE = process.argv.includes("--write");
const CLEANUP = process.argv.includes("--cleanup");
const ORG_ID = process.env.ORG_ID || "org_default";
const BROKER = "SMOKE TEST BROKER";

const cs = process.env.DATABASE_URL?.replace("sslmode=require", "sslmode=verify-full");
if (!cs) {
  console.error("DATABASE_URL missing — run with node --env-file=.env.seed");
  process.exit(1);
}
const pool = new pg.Pool({ connectionString: cs, max: 2, connectionTimeoutMillis: 10_000 });
const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });

const day = (offset) => new Date(Date.now() + offset * 86_400_000);

// grossRate/driverPay/netProfit in integer CENTS (money.ts law); 30% company cut.
const SEED_LOADS = [
  { loadNumber: "SMOKE-1", status: "Delivered", origin: "Newark, NJ", destination: "Charlotte, NC", vehicleInfo: "2021 Toyota Camry", vin: "SMOKE0000000TEST1", deliveryDate: day(-2), pickupDate: day(-4), grossRate: 95_000, needsReview: false },
  { loadNumber: "SMOKE-2", status: "Delivered", origin: "Philadelphia, PA", destination: "Atlanta, GA", vehicleInfo: "2019 Honda CR-V", vin: "SMOKE0000000TEST2", deliveryDate: day(-1), pickupDate: day(-3), grossRate: 120_000, needsReview: false },
  { loadNumber: "SMOKE-3", status: "InTransit", origin: "Baltimore, MD", destination: "Nashville, TN", vehicleInfo: "2022 Ford F-150", vin: "SMOKE0000000TEST3", deliveryDate: null, pickupDate: day(-1), grossRate: 140_000, needsReview: false },
  { loadNumber: "SMOKE-4", status: "Delivered", origin: "Trenton, NJ", destination: "Columbus, OH", vehicleInfo: "2020 Chevy Malibu", vin: "SMOKE0000000TEST4", deliveryDate: day(-1), pickupDate: day(-2), grossRate: 88_000, needsReview: true },
];

async function main() {
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.current_org', ${ORG_ID}, true)`;

    if (CLEANUP) {
      const loads = await tx.load.findMany({
        where: { orgId: ORG_ID, loadNumber: { startsWith: "SMOKE-" } },
        select: { id: true, loadNumber: true },
      });
      const ids = loads.map((l) => l.id);
      console.log(`cleanup: ${loads.length} smoke loads found:`, loads.map((l) => l.loadNumber).join(", ") || "(none)");
      if (!WRITE) { console.log("DRY RUN — add --write to delete"); return; }
      // Children first: a load may have picked up checkins/inspections/documents
      // during the smoke test itself.
      await tx.loadCheckin.deleteMany({ where: { orgId: ORG_ID, loadId: { in: ids } } });
      // Claims RESTRICT Load/Vehicle/LoadInspection — children first (e2e afterEach lesson)
      await tx.claimCost.deleteMany({ where: { orgId: ORG_ID, claim: { loadId: { in: ids } } } });
      await tx.claimDamageLink.deleteMany({ where: { orgId: ORG_ID, claim: { loadId: { in: ids } } } });
      await tx.claim.deleteMany({ where: { orgId: ORG_ID, loadId: { in: ids } } });
      // eslint-disable-next-line no-restricted-syntax -- test-data teardown is intentionally outside the product writer scan
      await tx.accident.deleteMany({ where: { orgId: ORG_ID, loadId: { in: ids } } });
      await tx.loadInspection.deleteMany({ where: { orgId: ORG_ID, loadId: { in: ids } } });
      await tx.document.updateMany({ where: { orgId: ORG_ID, loadId: { in: ids } }, data: { loadId: null } });
      await tx.financials.deleteMany({ where: { orgId: ORG_ID, loadId: { in: ids } } });
      await tx.load.deleteMany({ where: { orgId: ORG_ID, id: { in: ids } } });
      const broker = await tx.customer.findFirst({ where: { orgId: ORG_ID, name: BROKER }, select: { id: true } });
      if (broker) {
        const remaining = await tx.load.count({ where: { orgId: ORG_ID, customerId: broker.id } });
        if (remaining === 0) {
          await tx.customer.delete({ where: { id: broker.id } });
          console.log("cleanup: smoke broker deleted");
        } else {
          console.log(`cleanup: smoke broker kept (${remaining} non-smoke loads reference it?)`);
        }
      }
      console.log("cleanup: DONE");
      return;
    }

    const driver = await tx.driver.findFirst({
      where: { orgId: ORG_ID, name: { contains: "Umid", mode: "insensitive" } },
      select: { id: true, name: true },
    });
    if (!driver) {
      const names = await tx.driver.findMany({ where: { orgId: ORG_ID }, select: { name: true } });
      console.error("No driver matching 'Umid'. Drivers in org:", names.map((d) => d.name).join(", "));
      throw new Error("driver not found");
    }
    console.log(`driver: ${driver.name} (${driver.id})`);

    let broker = await tx.customer.findFirst({ where: { orgId: ORG_ID, name: BROKER }, select: { id: true } });
    if (!broker) {
      if (!WRITE) console.log(`would create broker "${BROKER}"`);
      else {
        broker = await tx.customer.create({ data: { orgId: ORG_ID, name: BROKER }, select: { id: true } });
        console.log(`broker created (${broker.id})`);
      }
    } else console.log(`broker exists (${broker.id})`);

    for (const seed of SEED_LOADS) {
      const exists = await tx.load.findFirst({
        where: { orgId: ORG_ID, loadNumber: seed.loadNumber },
        select: { id: true },
      });
      if (exists) { console.log(`${seed.loadNumber}: already seeded — skip`); continue; }
      if (!WRITE) { console.log(`would create ${seed.loadNumber} (${seed.status}${seed.needsReview ? ", needsReview" : ""}, $${(seed.grossRate / 100).toFixed(2)})`); continue; }

      const driverPay = Math.round(seed.grossRate * 0.7);
      const load = await tx.load.create({
        data: {
          orgId: ORG_ID,
          loadNumber: seed.loadNumber,
          status: seed.status,
          origin: seed.origin,
          destination: seed.destination,
          customerName: BROKER,
          customerId: broker?.id ?? null,
          vehicleInfo: seed.vehicleInfo,
          vin: seed.vin,
          paymentTerms: "Net 30",
          pickupDate: seed.pickupDate,
          deliveryDate: seed.deliveryDate,
          driverId: driver.id,
          needsReview: seed.needsReview,
          additionalNotes: "P1 smoke-test seed — safe to delete (scripts/seed-smoke-p1.mjs --cleanup)",
          financials: {
            create: {
              orgId: ORG_ID,
              grossRate: seed.grossRate,
              driverPay,
              netProfit: seed.grossRate - driverPay,
              invoiceStatus: "Pending",
            },
          },
        },
        select: { id: true, loadNumber: true },
      });
      console.log(`${load.loadNumber} created (${load.id})`);
    }
    console.log(WRITE ? "seed: DONE" : "DRY RUN — add --write to commit");
  });
}

main()
  .catch((e) => { console.error(e.message); process.exitCode = 1; })
  .finally(async () => { await prisma.$disconnect(); await pool.end(); });
