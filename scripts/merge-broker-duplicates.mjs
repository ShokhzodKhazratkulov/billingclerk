/**
 * Broker/customer de-duplication: the loadboard import created many name variants
 * of the same broker (Syngin vs Syngin Technology, Ready vs Ready Logistics,
 * CarsArrive vs billCarsarrive vs Carsarrive Network Inc., CSF vs CFS, …) plus a
 * dozen payment-notes that were miscaptured as broker names ("Cash to Maruf",
 * "Joes truck broke down"). This collapses each variant into its canonical broker
 * and routes the junk notes to "Unknown".
 *
 * The merge map (scripts/broker-merges.json) is a hand-reviewed list of
 * {from, to, loads[, junk]} — ONLY high-confidence same-broker variants and
 * obvious non-broker junk. The 69 real one-off brokers are left untouched.
 *
 * WHAT IT DOES per {from → to}:
 *   1. Repoint every Load.customerName = from  →  customerName = to, and set
 *      customerId to the canonical Customer's id (upserting the canonical if
 *      missing). "Unknown" targets get customerId = null.
 *   2. After all loads move, delete the now-orphaned variant Customer row. The
 *      Load→Customer relation is onDelete:SetNull, but loads are already repointed
 *      so nothing dangles. Variant rows carry no email/phone/address (verified),
 *      so no contact data is lost.
 *
 * SAFETY:
 *  - DRY-RUN BY DEFAULT. Prints the repoint plan + counts, writes NOTHING.
 *    Pass --write to commit.
 *  - NO MONEY. Touches only customerName / customerId and the Customer table.
 *  - RLS. All work inside a $transaction that sets app.current_org.
 *  - IDEMPOTENT. Re-running finds 0 loads under the variant names (already moved)
 *    and 0 variant Customer rows (already deleted) → no-op.
 *  - AUDITED. One broker.merge_duplicates AuditLog row.
 *
 * USAGE (from project dir):
 *   node --env-file=.env scripts/merge-broker-duplicates.mjs            # dry run
 *   node --env-file=.env scripts/merge-broker-duplicates.mjs --write    # commit
 */
import { readFileSync } from "node:fs";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";

const WRITE = process.argv.includes("--write");
const ORG_ID = process.env.ORG_ID || "org_default";

const connectionString = process.env.DATABASE_URL?.replace("sslmode=require", "sslmode=verify-full");
const pool = new pg.Pool({ connectionString, max: 4, connectionTimeoutMillis: 10_000 });
const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });

async function run() {
  const merges = JSON.parse(readFileSync(new URL("./broker-merges.json", import.meta.url), "utf8"));
  const realMerges = merges.filter((m) => m.to !== "Unknown");
  const junk = merges.filter((m) => m.to === "Unknown");

  // Count live loads under each `from` (authoritative, not the frozen json count).
  const liveCounts = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.current_org', ${ORG_ID}, true)`;
    const rows = await tx.load.groupBy({ by: ["customerName"], where: { orgId: ORG_ID, customerName: { in: merges.map((m) => m.from) } }, _count: { _all: true } });
    return Object.fromEntries(rows.map((r) => [r.customerName, r._count._all]));
  });

  console.log("Broker merge plan (variant → canonical):\n");
  let moved = 0;
  for (const m of realMerges) { const n = liveCounts[m.from] ?? 0; moved += n; console.log(`  ${m.from.padEnd(38)} (${String(n).padStart(3)}) → ${m.to}`); }
  console.log(`\nJunk (miscaptured notes) → Unknown:\n`);
  let junked = 0;
  for (const m of junk) { const n = liveCounts[m.from] ?? 0; junked += n; console.log(`  ${m.from.slice(0, 50).padEnd(52)} (${n})`); }
  console.log(`\n  ${realMerges.length} variant names → canonical (${moved} loads) · ${junk.length} junk → Unknown (${junked} loads)`);

  if (!WRITE) {
    console.log(`\n[DRY RUN] nothing written. Re-run with --write.`);
    return;
  }

  let loadsRepointed = 0;
  let customersDeleted = 0;
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.current_org', ${ORG_ID}, true)`;

    // canonical Customer ids (upsert real canonicals; Unknown → null)
    const canonIds = {};
    for (const to of [...new Set(realMerges.map((m) => m.to))]) {
      const c = await tx.customer.upsert({ where: { orgId_name: { orgId: ORG_ID, name: to } }, create: { orgId: ORG_ID, name: to }, update: {}, select: { id: true } });
      canonIds[to] = c.id;
    }

    for (const m of merges) {
      const to = m.to;
      const targetId = to === "Unknown" ? null : canonIds[to];
      const r = await tx.load.updateMany({
        where: { orgId: ORG_ID, customerName: m.from },
        data: { customerName: to === "Unknown" ? "Unknown" : to, customerId: targetId },
      });
      loadsRepointed += r.count;
      // delete the orphaned variant Customer row (loads already moved off it)
      const del = await tx.customer.deleteMany({ where: { orgId: ORG_ID, name: m.from } });
      customersDeleted += del.count;
    }

    try {
      await tx.auditLog.create({ data: { orgId: ORG_ID, action: "broker.merge_duplicates", entityType: "Customer", route: "scripts/merge-broker-duplicates.mjs", changes: JSON.stringify({ loadsRepointed, customersDeleted, variants: realMerges.length, junk: junk.length }) } });
    } catch (e) { console.warn(`audit write failed (merge still committed): ${e?.message ?? e}`); }
  }, { timeout: 120_000, maxWait: 10_000 });

  console.log(`\n[WRITE] repointed ${loadsRepointed} loads · deleted ${customersDeleted} duplicate Customer rows · audited.`);
}

run().catch((e) => { console.error(e); process.exitCode = 1; }).finally(async () => { await prisma.$disconnect(); await pool.end(); });
