import { describe, it, expect, beforeAll, afterAll } from "vitest";
import pg from "pg";

/**
 * DDL-DECLARATION proof for the PR 2.1 trip spine — `Trip`, `TripLoad`,
 * `TripStop`, `VehicleMovement`, `TripCommand` — installed by migration
 * 20260811210000_trip_spine.
 *
 * Three suites cover these tables and they do NOT overlap:
 *   - this file          the catalog says what the migration wrote  (no rows)
 *   - rls-behavior-trips the policies actually FILTER                (two roles)
 *   - trip-stop-reorder  the constraints actually REFUSE bad writes  (owner)
 *
 * What ONLY a catalog test can see:
 *
 *   - `relrowsecurity`. The repo-wide gate rls-coverage.test.ts checks
 *     `relforcerowsecurity` and nothing else. FORCE without ENABLE is not a
 *     configuration Postgres refuses — it is simply inert.
 *   - The policy EXPRESSION. rls-coverage counts policies by NAME, so a policy
 *     called `tenant_isolation` with `USING (true)` passes it while isolating
 *     nothing.
 *   - That the composite tenant keys are TOTAL uniques. A partial index cannot
 *     back a foreign key, so if someone "tidies" Trip_orgId_id_key by adding a
 *     WHERE, every child FK becomes undeclarable — and no behavior test notices
 *     until the next migration fails.
 *   - That the two ACTIVE-row uniques are still PARTIAL. Simplifying
 *     `WHERE "removedAt" IS NULL` into a plain unique reintroduces C-1 — a
 *     soft-removed membership permanently burning its load — and every behavior
 *     test still passes, because none of them removes and then re-adds.
 *   - FK ARITY. This is the security-critical one. A three-column stop FK and a
 *     one-column stop FK are both "a foreign key" to any test that only inserts
 *     valid rows; only the catalog distinguishes them.
 *
 * GATING: DATABASE_URL alone, following rls-coverage.test.ts. This file opens
 * exactly one connection, the owner's, and never touches RLS_APP_DATABASE_URL.
 * Gating a catalog-only suite on an app role it does not use silently skips the
 * FORCE check in every owner-only environment.
 */
const OWNER_URL = process.env.DATABASE_URL?.replace(
  "sslmode=require",
  "sslmode=verify-full"
);

/** The exact expression the migration writes for both USING and WITH CHECK. */
const TENANT_EXPR = `("orgId" = current_setting('app.current_org'::text, true))`;

const TRIP_TABLES = ["Trip", "TripLoad", "TripStop", "VehicleMovement", "TripCommand"] as const;

/**
 * Composite tenant keys. These must be TOTAL uniques — no WHERE — because a
 * partial index cannot back a foreign key.
 */
const COMPOSITE_TENANT_KEYS = [
  "Trip_orgId_id_key",
  "TripLoad_orgId_id_key",
  "TripLoad_orgId_id_loadId_key",
  "TripStop_orgId_id_key",
  "TripStop_orgId_tripId_id_key",
  "VehicleMovement_orgId_id_key",
] as const;

/** The ACTIVE-row partial uniques and the predicate each must carry. */
const PARTIAL_UNIQUES = [
  { index: "TripLoad_active_load_key", predicate: `"removedAt" IS NULL` },
  { index: "VehicleMovement_active_vehicle_key", predicate: `"removedAt" IS NULL` },
] as const;

/**
 * FK arity is the security assertion. `confdeltype` is Postgres's one-letter
 * delete action: 'c' = CASCADE, 'r' = RESTRICT, 'n' = SET NULL.
 */
const FK_SHAPES = [
  { table: "VehicleMovement", name: "VehicleMovement_pickupStop_fkey", cols: 3, del: "r" },
  { table: "VehicleMovement", name: "VehicleMovement_deliveryStop_fkey", cols: 3, del: "r" },
  { table: "VehicleMovement", name: "VehicleMovement_tripLoad_fkey", cols: 3, del: "r" },
  { table: "VehicleMovement", name: "VehicleMovement_vehicle_fkey", cols: 2, del: "r" },
  { table: "VehicleMovement", name: "VehicleMovement_trip_fkey", cols: 2, del: "c" },
  { table: "TripLoad", name: "TripLoad_trip_fkey", cols: 2, del: "c" },
  { table: "TripLoad", name: "TripLoad_load_fkey", cols: 2, del: "r" },
  { table: "TripStop", name: "TripStop_trip_fkey", cols: 2, del: "c" },
  { table: "TripCommand", name: "TripCommand_trip_fkey", cols: 2, del: "c" },
  { table: "Trip", name: "Trip_driver_fkey", cols: 2, del: "r" },
  { table: "Trip", name: "Trip_truck_fkey", cols: 2, del: "r" },
  { table: "Trip", name: "Trip_trailer_fkey", cols: 2, del: "r" },
  // The ONE deliberate single-column FK: mirrors Load.settledOnSettlementId.
  // Settlement exposes no (orgId, id) key and the settlement id is
  // server-derived inside the finalize transaction, never client-supplied.
  { table: "Trip", name: "Trip_settledOnSettlementId_fkey", cols: 1, del: "n" },
] as const;

describe.skipIf(!OWNER_URL)("RLS DDL — trip spine is declared as written", () => {
  let db: pg.Client;

  beforeAll(async () => {
    db = new pg.Client({ connectionString: OWNER_URL });
    await db.connect();
  });

  afterAll(async () => {
    if (db) await db.end();
  });

  it.each(TRIP_TABLES)("%s has ENABLE and FORCE row level security", async (table) => {
    const { rows } = await db.query<{ enabled: boolean; forced: boolean }>(
      `SELECT c.relrowsecurity AS enabled, c.relforcerowsecurity AS forced
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relname = $1`,
      [table]
    );
    expect(rows).toHaveLength(1);
    // ENABLE without FORCE lets the table OWNER bypass the policy, and the app
    // connects as owner in some environments. FORCE without ENABLE is inert.
    expect(rows[0].enabled, `${table} is missing ENABLE ROW LEVEL SECURITY`).toBe(true);
    expect(rows[0].forced, `${table} is missing FORCE ROW LEVEL SECURITY`).toBe(true);
  });

  it.each(TRIP_TABLES)("%s has exactly one tenant_isolation policy, both directions", async (table) => {
    const { rows } = await db.query<{
      polname: string;
      qual: string | null;
      withcheck: string | null;
    }>(
      `SELECT p.polname,
              pg_get_expr(p.polqual, p.polrelid)      AS qual,
              pg_get_expr(p.polwithcheck, p.polrelid) AS withcheck
         FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relname = $1`,
      [table]
    );
    // Exactly one: a second permissive policy is an OR, which widens access.
    expect(rows).toHaveLength(1);
    expect(rows[0].polname).toBe("tenant_isolation");
    expect(rows[0].qual).toBe(TENANT_EXPR);
    // A correct USING with a MISSING WITH CHECK reads safely and writes wrongly:
    // the session cannot SEE another org's trip but can still INSERT one
    // attributed to it.
    expect(rows[0].withcheck, `${table} policy has no WITH CHECK`).toBe(TENANT_EXPR);
  });

  it.each(COMPOSITE_TENANT_KEYS)("%s is a TOTAL unique — a partial cannot back an FK", async (index) => {
    const { rows } = await db.query<{ indexdef: string }>(
      `SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND indexname = $1`,
      [index]
    );
    expect(rows, `${index} does not exist`).toHaveLength(1);
    expect(rows[0].indexdef).toContain("CREATE UNIQUE INDEX");
    expect(rows[0].indexdef, `${index} became partial; every child FK is now undeclarable`).not.toContain(
      "WHERE"
    );
  });

  it.each(PARTIAL_UNIQUES)("$index is still PARTIAL on $predicate", async ({ index, predicate }) => {
    const { rows } = await db.query<{ indexdef: string }>(
      `SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND indexname = $1`,
      [index]
    );
    expect(rows, `${index} does not exist`).toHaveLength(1);
    expect(rows[0].indexdef).toContain("CREATE UNIQUE INDEX");
    // C-1: without the predicate, a soft-removed row burns the key forever.
    expect(rows[0].indexdef, `${index} lost its WHERE clause — C-1 is back`).toContain(predicate);
  });

  it.each(FK_SHAPES)(
    "$name on $table is a $cols-column FK with delete action $del",
    async ({ table, name, cols, del }) => {
      const { rows } = await db.query<{ cols: number; confdeltype: string }>(
        `SELECT array_length(conkey, 1) AS cols, confdeltype
           FROM pg_constraint
          WHERE conrelid = format('public.%I', $1::text)::regclass
            AND contype = 'f' AND conname = $2`,
        [table, name]
      );
      expect(rows, `${name} does not exist on ${table}`).toHaveLength(1);
      // THE security assertion. Dropping a column here makes the FK satisfiable
      // across tenants, because RI checks bypass row security.
      expect(Number(rows[0].cols), `${name} has the wrong arity`).toBe(cols);
      expect(rows[0].confdeltype, `${name} has the wrong ON DELETE`).toBe(del);
    }
  );

  it("every FK on the trip tables carries orgId as its first column, except the settlement mirror", async () => {
    // A sweep rather than a list, so a NEW FK added later without orgId is
    // caught even though nobody thought to add it to FK_SHAPES.
    const { rows } = await db.query<{ table: string; name: string; firstcol: string }>(
      `SELECT c.relname AS table, con.conname AS name, a.attname AS firstcol
         FROM pg_constraint con
         JOIN pg_class c ON c.oid = con.conrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
         JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = con.conkey[1]
        WHERE n.nspname = 'public' AND con.contype = 'f'
          AND c.relname = ANY($1::text[])
        ORDER BY c.relname, con.conname`,
      [[...TRIP_TABLES]]
    );
    const offenders = rows.filter(
      (r) => r.firstcol !== "orgId" && r.name !== "Trip_settledOnSettlementId_fkey"
    );
    expect(
      offenders,
      `these FKs do not lead with orgId and are therefore satisfiable cross-tenant: ${JSON.stringify(offenders)}`
    ).toEqual([]);
  });
});
