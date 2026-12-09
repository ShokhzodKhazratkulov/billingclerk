/**
 * Tier-2 field backfill: fill the loadNumber / paymentTerms / vehicleInfo /
 * destination fields that the original loadboard import left blank, from the
 * owner's doc (LoadBoard 2026 (1).xlsx).
 *
 * The plan (scripts/loadboard-tier2-fills.json) is produced OFFLINE by a
 * validated structural parser that reproduces the doc's per-week grand-total on
 * 26/27 weeks. Each DB load was matched to its doc load by (week + gross +
 * origin-prefix), with a confidence tier:
 *   - unique / unique-veh : the only load at that week+price+origin → every field
 *     safe to fill (loadNumber, paymentTerms, vehicleInfo, destination).
 *   - broker-consensus     : in a same-price cluster where ALL candidates share one
 *     broker → paymentTerms is safe (the exact load↔id pairing isn't, so NO
 *     loadNumber/vehicle for these).
 * loadNumber carries UNIQUE(orgId, loadNumber); the plan is already deduped
 * (multi-car orders keep the id on one load, and none collide with existing DB
 * loadNumbers) so inserts never violate the constraint.
 *
 * SAFETY:
 *  - DRY-RUN BY DEFAULT. Prints per-field counts + samples, writes NOTHING.
 *    Pass --write to commit.
 *  - FILL-ONLY. Every UPDATE has a "field IS NULL OR = ''" guard, so it never
 *    overwrites a value that's already set → idempotent, re-run fills 0.
 *  - RLS. All work inside a $transaction that sets app.current_org.
 *  - NO MONEY. This touches only descriptive fields (loadNumber/terms/vehicle/
 *    dest); grossRate/driverPay/netProfit are untouched.
 *  - AUDITED. One load.backfill_tier2 AuditLog row.
 *
 * USAGE (from project dir):
 *   node --env-file=.env scripts/backfill-tier2-fields.mjs            # dry run
 *   node --env-file=.env scripts/backfill-tier2-fields.mjs --write    # commit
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
  const plan = JSON.parse(readFileSync(new URL("./loadboard-tier2-fills.json", import.meta.url), "utf8"));
  const FIELDS = ["loadNumber", "paymentTerms", "vehicleInfo", "destination"];
  const counts = Object.fromEntries(FIELDS.map((f) => [f, plan.filter((p) => p[f] != null).length]));
  const byTier = {};
  for (const p of plan) byTier[p.tier] = (byTier[p.tier] ?? 0) + 1;

  console.log(`Tier-2 backfill plan: ${plan.length} loads to touch\n`);
  console.log("  fills per field:");
  for (const f of FIELDS) console.log(`    ${f.padEnd(14)} ${counts[f]}`);
  console.log("\n  match tiers:");
  for (const [t, n] of Object.entries(byTier)) console.log(`    ${t.padEnd(18)} ${n}`);
  console.log("\n  sample fills:");
  for (const p of plan.slice(0, 8)) {
    const fills = FIELDS.filter((f) => p[f] != null).map((f) => `${f}=${JSON.stringify(p[f])}`).join(" ");
    console.log(`    [${p.tier}] ${fills}`);
  }

  if (!WRITE) {
    console.log(`\n[DRY RUN] nothing written. Re-run with --write to fill ${plan.length} loads.`);
    return;
  }

  // Chunked UPDATEs. Each field written only where currently empty (fill-only guard),
  // so the write is idempotent and never clobbers an already-set value.
  let touched = 0;
  const filled = Object.fromEntries(FIELDS.map((f) => [f, 0]));
  const CHUNK = 200;
  for (let i = 0; i < plan.length; i += CHUNK) {
    const batch = plan.slice(i, i + CHUNK);
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${ORG_ID}, true)`;
      for (const p of batch) {
        for (const f of FIELDS) {
          if (p[f] == null) continue;
          // Column names are a fixed allowlist (FIELDS), never user input → safe to
          // interpolate the identifier; the value is parameterized.
          const col = `"${f}"`;
          const n = await tx.$executeRawUnsafe(
            `UPDATE "Load" SET ${col} = $1 WHERE id = $2 AND "orgId" = $3 AND (${col} IS NULL OR ${col} = '')`,
            p[f], p.id, ORG_ID,
          );
          if (n > 0) filled[f] += 1;
        }
        touched += 1;
      }
    }, { timeout: 120_000, maxWait: 10_000 });
    console.log(`  …${touched}/${plan.length}`);
  }

  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.current_org', ${ORG_ID}, true)`;
    try {
      await tx.auditLog.create({ data: { orgId: ORG_ID, action: "load.backfill_tier2", entityType: "Load", route: "scripts/backfill-tier2-fields.mjs", changes: JSON.stringify({ touched, filled, source: "loadboard-tier2-fills.json" }) } });
    } catch (e) { console.warn(`audit write failed (backfill still committed): ${e?.message ?? e}`); }
  }, { timeout: 30_000, maxWait: 10_000 });

  console.log(`\n[WRITE] touched ${touched} loads · filled ${JSON.stringify(filled)} · audited.`);
}

run().catch((e) => { console.error(e); process.exitCode = 1; }).finally(async () => { await prisma.$disconnect(); await pool.end(); });
