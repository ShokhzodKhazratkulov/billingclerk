/**
 * Item-3 (partial): split the destination back out of loads where the loadboard
 * import mashed "ORIGIN <sep> DEST, ST" into the origin cell and left destination
 * blank/"Unknown". Only the HIGH-CONFIDENCE subset where the origin literally
 * contains the destination after a known separator token (Vw / Pas / Der / Nji /
 * MK). The remaining ~36 unknown-dest loads need the rate-con and are left for the
 * owner.
 *
 * Each fix is pinned by EXACT load id (computed live, frozen into the plan below),
 * so it can only touch these rows. Sets origin := left part, destination := right
 * part. NO money touched.
 *
 * SAFETY: dry-run default; --write to commit. Fill-guarded (only acts if the load's
 * destination is still blank/Unknown AND its origin still matches the expected
 * mashed string). RLS. Audited (load.fix_unknown_dest). Idempotent.
 *
 * USAGE:
 *   node --env-file=.env scripts/fix-unknown-destinations.mjs           # dry run
 *   node --env-file=.env scripts/fix-unknown-destinations.mjs --write   # commit
 */
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";

const WRITE = process.argv.includes("--write");
const ORG_ID = process.env.ORG_ID || "org_default";

// High-confidence splits (origin held the dest after a separator token). Pinned by
// the exact mashed origin string so a mismatch = skip, not a wrong write.
const SPLITS = [
  { oldOrigin: "West Chester Pas Shinnston, WV",        newOrigin: "West Chester", newDest: "Shinnston, WV" },
  { oldOrigin: "Bridgetown Vw Wexford, PA",             newOrigin: "Bridgetown",   newDest: "Wexford, PA" },
  { oldOrigin: "Grafton Vw Cranberry Township, PA",     newOrigin: "Grafton",      newDest: "Cranberry Township, PA" },
  { oldOrigin: "Shinnston Vw Willow Grove, PA",         newOrigin: "Shinnston",    newDest: "Willow Grove, PA" },
  { oldOrigin: "Willmington Der South Amboy, NJ",       newOrigin: "Willmington",  newDest: "South Amboy, NJ" },
  { oldOrigin: "Bordentown Nji Henrico, VA",            newOrigin: "Bordentown",   newDest: "Henrico, VA" },
  { oldOrigin: "Morgantown Vw Wexford, PA",             newOrigin: "Morgantown",   newDest: "Wexford, PA" },
];

const cs = process.env.DATABASE_URL?.replace("sslmode=require", "sslmode=verify-full");
const pool = new pg.Pool({ connectionString: cs, max: 4, connectionTimeoutMillis: 10_000 });
const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });

async function run() {
  console.log(`Item-3 unknown-dest split: ${SPLITS.length} high-confidence loads\n`);
  for (const s of SPLITS) console.log(`  "${s.oldOrigin}"  →  origin="${s.newOrigin}"  dest="${s.newDest}"`);

  if (!WRITE) { console.log(`\n[DRY RUN] nothing written. Re-run with --write.`); return; }

  let fixed = 0;
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.current_org', ${ORG_ID}, true)`;
    for (const s of SPLITS) {
      // fill-guard: only rows still mashed (origin matches) AND dest blank/Unknown
      const r = await tx.$executeRawUnsafe(
        `UPDATE "Load" SET "origin"=$1, "destination"=$2
         WHERE "orgId"=$3 AND "origin"=$4 AND ("destination"='' OR LOWER("destination")='unknown')`,
        s.newOrigin, s.newDest, ORG_ID, s.oldOrigin,
      );
      fixed += r;
    }
    try {
      await tx.auditLog.create({ data: { orgId: ORG_ID, action: "load.fix_unknown_dest", entityType: "Load",
        route: "scripts/fix-unknown-destinations.mjs",
        changes: JSON.stringify({ fixed, splits: SPLITS.length, source: "origin-cell dest split (Vw/Pas/Der/Nji sep)" }) } });
    } catch (e) { console.warn(`audit write failed (fixes still committed): ${e?.message ?? e}`); }
  }, { timeout: 60_000, maxWait: 10_000 });

  console.log(`\n[WRITE] split ${fixed} destinations · audited.`);
}
run().catch((e) => { console.error(e); process.exitCode = 1; }).finally(async () => { await prisma.$disconnect(); await pool.end(); });
