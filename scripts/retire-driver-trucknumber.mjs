/**
 * FLT-1's counted truckNumber -> truckId resolution (spec §7.1). THIS SCRIPT
 * NEVER WRITES — the migration (20260828180000, part 3) owns the write. This
 * script owns the COUNT and the BEFORE-IMAGE, because a migration.sql cannot
 * print and the definition of done demands a number
 * (docs/QUICKMANAGE_IMPLEMENTATION_PLAN.md:1822).
 *
 * Prints five sets, run BEFORE the migration:
 *   A. census                      — total drivers / with truckId / with truckNumber
 *   B. EXACTLY resolvable          — precisely what the migration's UPDATE writes
 *   C. NEAR MISSES (case/whitespace only) — NOT auto-resolved, owner decides
 *   D. UNRESOLVED                  — no active truck in the org carries this number
 *   F. BLOCKED (panel A3 / L1-F1)  — resolves by unitNumber but the migration's
 *      TWO extra WHERE predicates keep it inert: the truck is already held by
 *      another active driver, or a duplicate active claimant makes the target
 *      ambiguous. Owner decides who really gets the truck.
 *
 * And, with --after, the post-migration invariant:
 *   E. mirror drift (must be 0)    — "truckNumber is a function of truckId"
 *
 * EXACT match only (never ILIKE/TRIM) — Truck_orgId_unitNumber_active_key is
 * case-sensitive, so a fuzzy match could select two different trucks for one
 * string with no rule saying which the owner meant (spec §2 part 3's header).
 *
 * USAGE: node --env-file=.env.local scripts/retire-driver-trucknumber.mjs [--json] [--after]
 * No --write flag exists on purpose.
 */
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";

const args = process.argv.slice(2);
const JSON_OUT = args.includes("--json");
const AFTER = args.includes("--after");

const cs = process.env.DATABASE_URL?.replace("sslmode=require", "sslmode=verify-full");
const pool = new pg.Pool({ connectionString: cs, max: 4, connectionTimeoutMillis: 10_000 });
const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });

/**
 * Panel A3 / L1-F3: this script reads FORCE-RLS tables (Driver, Truck) with
 * no GUC set. Under the production app role (rls_app, NOBYPASSRLS) every
 * query above returns 0 rows and this would report a false-clean "MIRROR
 * DRIFT 0" against a database that actually holds drivers. Refuse instead of
 * reporting a silent false green.
 */
async function assertBypassRls() {
  const [{ bypass }] = await prisma.$queryRawUnsafe(
    `SELECT (rolsuper OR rolbypassrls) AS bypass FROM pg_roles WHERE rolname = current_user`,
  );
  if (!bypass) {
    console.error(
      "refusing: DATABASE_URL role cannot see FORCE-RLS rows (needs BYPASSRLS/owner) — " +
        "every count below would silently read as 0. Use the migration/owner connection string.",
    );
    process.exitCode = 2;
    await prisma.$disconnect();
    await pool.end();
    process.exit(2);
  }
}

async function census() {
  const rows = await prisma.$queryRawUnsafe(`
    SELECT count(*)::int AS drivers,
           count(*) FILTER (WHERE "truckId"     IS NOT NULL)::int AS with_truck_id,
           count(*) FILTER (WHERE "truckNumber" IS NOT NULL)::int AS with_truck_number
    FROM public."Driver";
  `);
  return rows[0];
}

// Mirrors the migration UPDATE's WHERE exactly, INCLUDING the two panel A2 /
// L1-F1 predicates, so this set is precisely what the migration writes — no
// more, no less.
async function resolvable() {
  return prisma.$queryRawUnsafe(`
    SELECT d."orgId", d."id", d."name", d."truckNumber", t."id" AS resolved_truck_id
    FROM public."Driver" d
    JOIN public."Truck" t
      ON t."orgId" = d."orgId" AND t."archivedAt" IS NULL AND t."unitNumber" = d."truckNumber"
    WHERE d."truckId" IS NULL AND d."truckNumber" IS NOT NULL
      AND NOT EXISTS (
            SELECT 1 FROM public."Driver" o
             WHERE o."orgId" = d."orgId"
               AND o."truckId" = t."id"
               AND o."status" <> 'Inactive'
               AND o."id" <> d."id"
          )
      AND (
            d."status" = 'Inactive'
            OR (
                 SELECT count(*) FROM public."Driver" o2
                  WHERE o2."orgId" = d."orgId"
                    AND o2."truckNumber" = d."truckNumber"
                    AND o2."truckId" IS NULL
                    AND o2."status" <> 'Inactive'
               ) = 1
          )
    ORDER BY d."orgId", d."name";
  `);
}

// Set F (panel A3 / L1-F1): resolves by unitNumber (would have been in set B
// under the OLD, unguarded join) but is BLOCKED by one of the two migration
// predicates — the truck is already claimed by another active driver, or a
// duplicate active claimant makes the target ambiguous.
async function blocked() {
  return prisma.$queryRawUnsafe(`
    SELECT d."orgId", d."id", d."name", d."truckNumber", t."id" AS would_be_truck_id,
           CASE
             WHEN EXISTS (
                    SELECT 1 FROM public."Driver" o
                     WHERE o."orgId" = d."orgId"
                       AND o."truckId" = t."id"
                       AND o."status" <> 'Inactive'
                       AND o."id" <> d."id"
                  ) THEN 'truck already held by another active driver'
             ELSE 'duplicate active claimants of this truckNumber text'
           END AS reason
    FROM public."Driver" d
    JOIN public."Truck" t
      ON t."orgId" = d."orgId" AND t."archivedAt" IS NULL AND t."unitNumber" = d."truckNumber"
    WHERE d."truckId" IS NULL AND d."truckNumber" IS NOT NULL
      AND NOT (
            NOT EXISTS (
              SELECT 1 FROM public."Driver" o
               WHERE o."orgId" = d."orgId"
                 AND o."truckId" = t."id"
                 AND o."status" <> 'Inactive'
                 AND o."id" <> d."id"
            )
            AND (
                  d."status" = 'Inactive'
                  OR (
                       SELECT count(*) FROM public."Driver" o2
                        WHERE o2."orgId" = d."orgId"
                          AND o2."truckNumber" = d."truckNumber"
                          AND o2."truckId" IS NULL
                          AND o2."status" <> 'Inactive'
                     ) = 1
                )
          )
    ORDER BY d."orgId", d."name";
  `);
}

async function nearMisses() {
  return prisma.$queryRawUnsafe(`
    SELECT d."orgId", d."id", d."name", d."truckNumber", t."id", t."unitNumber"
    FROM public."Driver" d
    JOIN public."Truck" t
      ON t."orgId" = d."orgId" AND t."archivedAt" IS NULL
     AND lower(btrim(t."unitNumber")) = lower(btrim(d."truckNumber"))
     AND t."unitNumber" <> d."truckNumber"
    WHERE d."truckId" IS NULL AND d."truckNumber" IS NOT NULL;
  `);
}

async function unresolved() {
  return prisma.$queryRawUnsafe(`
    SELECT d."orgId", d."id", d."name", d."truckNumber"
    FROM public."Driver" d
    WHERE d."truckId" IS NULL AND d."truckNumber" IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM public."Truck" t
        WHERE t."orgId" = d."orgId" AND t."archivedAt" IS NULL
          AND lower(btrim(t."unitNumber")) = lower(btrim(d."truckNumber"))
      );
  `);
}

async function mirrorDrift() {
  const rows = await prisma.$queryRawUnsafe(`
    SELECT count(*)::int AS mirror_drift
    FROM public."Driver" d
    LEFT JOIN public."Truck" t ON t."orgId" = d."orgId" AND t."id" = d."truckId"
    WHERE d."truckId" IS NOT NULL
      AND d."truckNumber" IS DISTINCT FROM t."unitNumber";
  `);
  return rows[0].mirror_drift;
}

function stringifyBigInts(value) {
  return JSON.stringify(value, (_key, v) => (typeof v === "bigint" ? Number(v) : v), 2);
}

async function main() {
  await assertBypassRls();

  const a = await census();
  const b = await resolvable();
  const c = await nearMisses();
  const d = await unresolved();
  const f = await blocked();

  if (JSON_OUT) {
    // The before-image IS the undo set (migration header's own ROLLBACK note):
    // every row this migration's UPDATE would touch, with enough to reverse it
    // (SET "truckId" = NULL, "truckNumber" = <the value printed here>).
    console.log(stringifyBigInts({ census: a, resolvable: b, nearMisses: c, unresolved: d, blocked: f }));
  } else {
    console.log("A. CENSUS");
    console.table(a);
    console.log(`\nB. EXACTLY RESOLVABLE (${b.length}) — what the migration's UPDATE writes`);
    console.table(b);
    console.log(`\nC. NEAR MISSES (${c.length}) — case/whitespace only, NOT auto-resolved — OWNER DECIDES`);
    console.table(c);
    console.log(`\nD. UNRESOLVED (${d.length}) — no active truck in the org carries this number — OWNER ITEMS`);
    console.table(d);
    console.log(
      `\nF. BLOCKED (${f.length}) — truck already held by another active driver / duplicate claimants — OWNER DECIDES`,
    );
    console.table(f);
  }

  if (AFTER) {
    const drift = await mirrorDrift();
    console.log(`\nE. MIRROR DRIFT (post-migration invariant, must be 0): ${drift}`);
    if (drift !== 0) process.exitCode = 1;
  }
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
    await pool.end();
  });
