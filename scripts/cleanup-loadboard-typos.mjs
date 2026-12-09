/**
 * Second cleanup pass: merge the TYPO/doubled-letter broker variants the first
 * cleanup's case-only mergeKey missed (it collapses case + punctuation, never a
 * misspelling). This list is HAND-CONFIRMED from the near-miss detector — we do NOT
 * loosen the merge to fuzzy matching, because that wrongly fuses genuinely-distinct
 * brokers like SYNC vs SYCN. Each entry: { keep, merge:[variants] }.
 *
 * Also blanks one remaining free-text non-broker ("Should Zelle") like the
 * payment-notes (method already in additionalNotes).
 *
 * Dry-run by default; --write commits. RLS/GUC-scoped, audited.
 * USAGE: node --env-file=.env scripts/cleanup-loadboard-typos.mjs [--write]
 */
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";

const WRITE = process.argv.slice(2).includes("--write");
const ORG_ID = process.env.ORG_ID || "org_default";
const cs = process.env.DATABASE_URL?.replace("sslmode=require", "sslmode=verify-full");
const pool = new pg.Pool({ connectionString: cs, max: 4, connectionTimeoutMillis: 10_000 });
const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });

// Hand-confirmed typo merges (keep ← variants).
const MERGES = [
  { keep: "Syngin", merge: ["Syyngin"] },
  { keep: "Ready", merge: ["Readyy"] },
  { keep: "Carsarrive", merge: ["Carsarerive", "Carsarrove", "Carsarrve"] },
  { keep: "RoadRunner", merge: ["RoadRunneer"] },
  { keep: "Dealer Direct", merge: ["Dealer DIrect T"] },
  { keep: "Roadana", merge: ["Rodana"] },
];
const BLANK_NONBROKERS = ["Should Zelle"];

async function run() {
  const r = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.current_org', ${ORG_ID}, true)`;
    const byName = new Map((await tx.customer.findMany({ where: { orgId: ORG_ID }, select: { id: true, name: true } })).map((c) => [c.name, c]));

    let mergedLoads = 0, deleted = 0, blanked = 0;
    const plan = [];
    for (const m of MERGES) {
      const keepRow = byName.get(m.keep);
      if (!keepRow) { plan.push(`SKIP keep "${m.keep}" not found`); continue; }
      for (const v of m.merge) {
        const vr = byName.get(v);
        if (!vr) continue;
        plan.push(`"${v}" → "${m.keep}"`);
        if (WRITE) {
          const u = await tx.load.updateMany({ where: { orgId: ORG_ID, customerId: vr.id }, data: { customerId: keepRow.id, customerName: keepRow.name } });
          mergedLoads += u.count;
          await tx.customer.deleteMany({ where: { id: vr.id, orgId: ORG_ID } });
          deleted += 1;
        }
      }
    }
    for (const name of BLANK_NONBROKERS) {
      const c = byName.get(name);
      if (!c) continue;
      plan.push(`BLANK "${name}" (payment note)`);
      if (WRITE) {
        const u = await tx.load.updateMany({ where: { orgId: ORG_ID, customerId: c.id }, data: { customerId: null, customerName: "" } });
        blanked += u.count;
        await tx.customer.deleteMany({ where: { id: c.id, orgId: ORG_ID } });
        deleted += 1;
      }
    }

    console.log(`\nplan:\n  ${plan.join("\n  ")}`);
    if (!WRITE) { console.log(`\n[DRY RUN] nothing written. Re-run with --write.`); return { dryRun: true }; }
    await tx.auditLog.create({ data: { orgId: ORG_ID, action: "load.cleanup_typos", entityType: "Load", route: "scripts/cleanup-loadboard-typos.mjs", changes: JSON.stringify({ mergedLoads, deleted, blanked }) } });
    return { dryRun: false, mergedLoads, deleted, blanked };
  }, { timeout: 60_000, maxWait: 10_000 });

  if (!r.dryRun) console.log(`\n[WRITE] merged ${r.mergedLoads} loads · blanked ${r.blanked} · deleted ${r.deleted} customers · audited.`);
}

run().catch((e) => { console.error(e); process.exitCode = 1; }).finally(async () => { await prisma.$disconnect(); await pool.end(); });
