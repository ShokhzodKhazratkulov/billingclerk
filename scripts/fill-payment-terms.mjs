/**
 * Item-3 (partial): fill paymentTerms = "Bill/<broker>" on loads that have a real
 * known broker but a blank terms field, so reports can auto-split billable vs cash.
 *
 * ONLY touches loads where customerName is a real broker name (non-empty, not
 * "Unknown", and not a payment-note masquerading as a broker — those are COD and
 * excluded by the same regex used to classify them). Sets terms to "Bill/<broker>"
 * using the broker's short tag. NO money touched.
 *
 * SAFETY: dry-run default; --write to commit. Fill-only guard ("paymentTerms IS
 * NULL OR = ''") so it never overwrites an existing term → idempotent. RLS.
 * Audited (load.fill_payment_terms).
 *
 * USAGE:
 *   node --env-file=.env scripts/fill-payment-terms.mjs           # dry run
 *   node --env-file=.env scripts/fill-payment-terms.mjs --write   # commit
 */
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";

const WRITE = process.argv.includes("--write");
const ORG_ID = process.env.ORG_ID || "org_default";
// notes miscaptured as broker names → these are COD, never get a Bill/ term.
const NOTE_RE = /cash|zelle|check|joe|maruf|text|call|paid|deposit/i;

// short broker tag for the "Bill/<tag>" term, matching the loadboard's own style.
function tagFor(name) {
  const n = name.trim();
  const map = {
    "Ready Logistics": "Ready", "Syngin Technology": "Syngin",
    "Carsarrive Network Inc.": "Carsarrive", "Beacon Shipping Logistics": "Beacon",
    "RPM Freight Systems": "RPM", "Montway Auto Transport": "Montway",
  };
  if (map[n]) return map[n];
  // else: first word, capped — keeps "Maac" / "Acertus" / "Preowned" intact
  return n.split(/[\s/]+/)[0];
}

const cs = process.env.DATABASE_URL?.replace("sslmode=require", "sslmode=verify-full");
const pool = new pg.Pool({ connectionString: cs, max: 4, connectionTimeoutMillis: 10_000 });
const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });

async function run() {
  const targets = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.current_org', ${ORG_ID}, true)`;
    const rows = await tx.$queryRaw`
      SELECT l."id", l."customerName"
      FROM "Load" l
      WHERE l."orgId"=${ORG_ID} AND (l."paymentTerms" IS NULL OR l."paymentTerms"='')
        AND l."customerName" IS NOT NULL AND l."customerName" <> '' AND l."customerName" <> 'Unknown'`;
    // exclude note-as-broker (COD) rows
    return rows.filter((r) => !NOTE_RE.test(r.customerName)).map((r) => ({ id: r.id, term: `Bill/${tagFor(r.customerName)}`, broker: r.customerName }));
  }, { timeout: 60_000 });

  const byTerm = {};
  for (const t of targets) byTerm[t.term] = (byTerm[t.term] ?? 0) + 1;
  console.log(`Fill paymentTerms on ${targets.length} loads (known broker, blank terms):\n`);
  for (const [term, n] of Object.entries(byTerm).sort((a, b) => b[1] - a[1])) console.log(`  ${term.padEnd(20)} ×${n}`);

  if (!WRITE) { console.log(`\n[DRY RUN] nothing written. Re-run with --write.`); return; }

  let filled = 0;
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.current_org', ${ORG_ID}, true)`;
    for (const t of targets) {
      const n = await tx.$executeRawUnsafe(
        `UPDATE "Load" SET "paymentTerms"=$1 WHERE "id"=$2 AND "orgId"=$3 AND ("paymentTerms" IS NULL OR "paymentTerms"='')`,
        t.term, t.id, ORG_ID,
      );
      filled += n;
    }
    try {
      await tx.auditLog.create({ data: { orgId: ORG_ID, action: "load.fill_payment_terms", entityType: "Load",
        route: "scripts/fill-payment-terms.mjs",
        changes: JSON.stringify({ filled, byTerm, source: "known-broker -> Bill/<broker>" }) } });
    } catch (e) { console.warn(`audit write failed (fills still committed): ${e?.message ?? e}`); }
  }, { timeout: 60_000, maxWait: 10_000 });

  console.log(`\n[WRITE] filled ${filled} payment terms · audited.`);
}
run().catch((e) => { console.error(e); process.exitCode = 1; }).finally(async () => { await prisma.$disconnect(); await pool.end(); });
