/**
 * TMA demo data — TEMPORARY rows for walking the driver Mini App.
 *
 * Seeds 4 clearly-marked loads (loadNumber TMADEMO-1..4, broker "TMA DEMO BROKER")
 * assigned to the driver whose name matches "Umid", chosen to light up every
 * Phase 2 surface:
 *   TMADEMO-1  InTransit,  due today      → Today "Now" section + delivery action
 *   TMADEMO-2  InTransit,  overdue 2d     → red overdue treatment
 *   TMADEMO-3  Pending,    due in 3d, COD → loud amber "Collect $X" badge + carry card
 *   TMADEMO-4  Delivered,  yesterday      → "Recently delivered", no countdown
 *
 * Money is integer CENTS (money.ts law). paymentMethod — NOT paymentTerms — is
 * what the COD badge reads, so TMADEMO-3 sets it explicitly.
 *
 * Idempotent: an existing TMADEMO-n loadNumber is skipped. Dry-run by default;
 * --write commits. --cleanup --write deletes everything this script seeded
 * (children first) and drops the demo broker if nothing else references it.
 * RLS/GUC-scoped like every script in this directory.
 *
 * DELIBERATELY DOES NOT CREATE SETTLEMENTS. A statement is money: ledgerVersion,
 * payoutCents, COD policy snapshots and statement numbering all have invariants
 * the app enforces, and a hand-INSERTed row can trip the stored-vs-recomputed
 * guard (a wrong payoutCents throws MoneyError on read). Generate a settlement
 * through the app's own Settlements screen from these delivered loads instead —
 * that exercises the real code path and produces a statement the TMA can render.
 *
 * USAGE: node --env-file=.env.seed scripts/seed-tma-demo.mjs [--write|--cleanup --write]
 */
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";

const WRITE = process.argv.includes("--write");
const CLEANUP = process.argv.includes("--cleanup");
const ORG_ID = process.env.ORG_ID || "org_default";
const BROKER = "TMA DEMO BROKER";
const PREFIX = "TMADEMO-";

const cs = process.env.DATABASE_URL?.replace("sslmode=require", "sslmode=verify-full");
if (!cs) {
  console.error("DATABASE_URL missing — run with node --env-file=.env.seed");
  process.exit(1);
}
const pool = new pg.Pool({ connectionString: cs, max: 2, connectionTimeoutMillis: 10_000 });
const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });

const day = (offset) => new Date(Date.now() + offset * 86_400_000);

// grossRate/driverPay/netProfit in integer CENTS; 30% company cut.
const SEED_LOADS = [
  {
    loadNumber: "TMADEMO-1",
    status: "InTransit",
    origin: "Atlanta, GA",
    destination: "Nashville, TN",
    vehicleInfo: "2024 Porsche Macan",
    vehicleColor: "Chalk",
    vin: "TMADEMO000000001",
    pickupDate: day(-1),
    promisedDeliveryDate: day(0),
    deliveryDate: null,
    grossRate: 120_000,
    paymentMethod: "BILL",
  },
  {
    loadNumber: "TMADEMO-2",
    status: "InTransit",
    origin: "Savannah, GA",
    destination: "Knoxville, TN",
    vehicleInfo: "2022 BMW X5",
    vehicleColor: "Alpine White",
    vin: "TMADEMO000000002",
    pickupDate: day(-4),
    promisedDeliveryDate: day(-2),
    deliveryDate: null,
    grossRate: 145_000,
    paymentMethod: "BILL",
  },
  {
    loadNumber: "TMADEMO-3",
    status: "Pending",
    origin: "Marietta, GA",
    destination: "Charlotte, NC",
    vehicleInfo: "2023 Ford F-150",
    vehicleColor: "Carbonized Gray",
    vin: "TMADEMO000000003",
    pickupDate: day(1),
    promisedDeliveryDate: day(3),
    deliveryDate: null,
    grossRate: 98_000,
    // The COD case. The badge reads paymentMethod ONLY — paymentTerms is the
    // free-text wording off the source document and is not authoritative.
    paymentMethod: "COD",
  },
  {
    loadNumber: "TMADEMO-4",
    status: "Delivered",
    origin: "Columbus, GA",
    destination: "Birmingham, AL",
    vehicleInfo: "2021 Toyota Highlander",
    vehicleColor: "Midnight Black",
    vin: "TMADEMO000000004",
    pickupDate: day(-3),
    promisedDeliveryDate: day(-1),
    deliveryDate: day(-1),
    grossRate: 76_000,
    paymentMethod: "BILL",
  },
];

async function main() {
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.current_org', ${ORG_ID}, true)`;

    if (CLEANUP) {
      const loads = await tx.load.findMany({
        where: { orgId: ORG_ID, loadNumber: { startsWith: PREFIX } },
        select: { id: true, loadNumber: true },
      });
      const ids = loads.map((l) => l.id);
      console.log(
        `cleanup: ${loads.length} demo loads found:`,
        loads.map((l) => l.loadNumber).join(", ") || "(none)"
      );
      if (!WRITE) {
        console.log("DRY RUN — add --write to delete");
        return;
      }

      // A settlement line referencing one of these loads means the row is part
      // of real payroll now. Refuse rather than silently corrupting a statement.
      const settled = await tx.settlementLine.count({
        where: { orgId: ORG_ID, loadId: { in: ids } },
      });
      if (settled > 0) {
        throw new Error(
          `refusing cleanup: ${settled} settlement line(s) reference these loads. ` +
            `Void or delete the settlement first.`
        );
      }

      // Children first — the demo loads may have collected check-ins,
      // inspections or documents while being walked through.
      await tx.loadCheckin.deleteMany({ where: { orgId: ORG_ID, loadId: { in: ids } } });
      // Claims RESTRICT Load/Vehicle/LoadInspection — children first (e2e afterEach lesson)
      await tx.claimCost.deleteMany({ where: { orgId: ORG_ID, claim: { loadId: { in: ids } } } });
      await tx.claimDamageLink.deleteMany({ where: { orgId: ORG_ID, claim: { loadId: { in: ids } } } });
      await tx.claim.deleteMany({ where: { orgId: ORG_ID, loadId: { in: ids } } });
      // eslint-disable-next-line no-restricted-syntax -- test-data teardown is intentionally outside the product writer scan
      await tx.accident.deleteMany({ where: { orgId: ORG_ID, loadId: { in: ids } } });
      await tx.loadInspection.deleteMany({ where: { orgId: ORG_ID, loadId: { in: ids } } });
      await tx.document.updateMany({
        where: { orgId: ORG_ID, loadId: { in: ids } },
        data: { loadId: null },
      });

      // P6 mirrors money out of legacy Financials into OrderFinancials and
      // LoadCompensation on insert, and a BEFORE DELETE trigger refuses to drop
      // a Financials row while those mirrors survive
      // ("P6 normalized money must be removed by the governed draft cleanup").
      // The governed writer signals ownership of the teardown with a
      // transaction-local marker; with it set, the reject is skipped and the
      // mirrors are removed explicitly here in dependency order.
      await tx.$executeRaw`SELECT set_config('app.p6_canonical_write', 'on', true)`;
      // Must match legacyOrderId() in src/lib/p6/legacy-sync.ts and the SQL
      // p6_legacy_order_id() the trigger itself uses.
      const orderIds = ids.map((id) => `p6o_${id}`);
      await tx.loadCompensation.deleteMany({ where: { loadId: { in: ids } } });
      await tx.orderFinancials.deleteMany({ where: { orderId: { in: orderIds } } });
      await tx.financials.deleteMany({ where: { orgId: ORG_ID, loadId: { in: ids } } });
      // Vehicle carries a RESTRICT foreign key to Load via assignedLoadId, so
      // the mirrored vehicles must go BEFORE their loads — deleting the Load
      // first is refused outright rather than cascading.
      await tx.vehicle.deleteMany({ where: { orderId: { in: orderIds } } });
      await tx.load.deleteMany({ where: { orgId: ORG_ID, id: { in: ids } } });
      await tx.order.deleteMany({ where: { orgId: ORG_ID, id: { in: orderIds } } });

      const broker = await tx.customer.findFirst({
        where: { orgId: ORG_ID, name: BROKER },
        select: { id: true },
      });
      if (broker) {
        const remaining = await tx.load.count({
          where: { orgId: ORG_ID, customerId: broker.id },
        });
        if (remaining === 0) {
          await tx.customer.delete({ where: { id: broker.id } });
          console.log("cleanup: demo broker deleted");
        } else {
          console.log(`cleanup: demo broker kept (${remaining} other loads reference it)`);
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

    let broker = await tx.customer.findFirst({
      where: { orgId: ORG_ID, name: BROKER },
      select: { id: true },
    });
    if (!broker) {
      if (!WRITE) console.log(`would create broker "${BROKER}"`);
      else {
        broker = await tx.customer.create({
          data: { orgId: ORG_ID, name: BROKER },
          select: { id: true },
        });
        console.log(`broker created (${broker.id})`);
      }
    } else {
      console.log(`broker exists (${broker.id})`);
    }

    for (const seed of SEED_LOADS) {
      const exists = await tx.load.findFirst({
        where: { orgId: ORG_ID, loadNumber: seed.loadNumber },
        select: { id: true },
      });
      if (exists) {
        console.log(`${seed.loadNumber}: already seeded — skip`);
        continue;
      }
      const driverPay = Math.round(seed.grossRate * 0.7);
      if (!WRITE) {
        console.log(
          `would create ${seed.loadNumber} (${seed.status}` +
            `${seed.paymentMethod === "COD" ? ", COD" : ""}` +
            `, gross $${(seed.grossRate / 100).toFixed(2)}` +
            `, driver $${(driverPay / 100).toFixed(2)})`
        );
        continue;
      }

      await tx.load.create({
        data: {
          orgId: ORG_ID,
          loadNumber: seed.loadNumber,
          status: seed.status,
          origin: seed.origin,
          destination: seed.destination,
          customerName: BROKER,
          customerId: broker?.id ?? null,
          vehicleInfo: seed.vehicleInfo,
          vehicleColor: seed.vehicleColor,
          vin: seed.vin,
          paymentTerms: seed.paymentMethod === "COD" ? "COD" : "Net 30",
          paymentMethod: seed.paymentMethod,
          pickupDate: seed.pickupDate,
          promisedDeliveryDate: seed.promisedDeliveryDate,
          deliveryDate: seed.deliveryDate,
          driverId: driver.id,
          additionalNotes:
            "TMA demo seed — safe to delete (scripts/seed-tma-demo.mjs --cleanup --write)",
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
      });
      console.log(`${seed.loadNumber}: created`);
    }

    if (!WRITE) console.log("\nDRY RUN — add --write to commit");
  });
}

main()
  .catch((error) => {
    console.error(error.message ?? error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
    await pool.end();
  });
