import { describe, it, expect, beforeAll, afterAll } from "vitest";
import pg from "pg";

/**
 * DDL-DECLARATION proof for the Trip Operations PR 1 fleet tables — `Truck` and
 * `Trailer` — plus the four composite tenant keys that migration
 * 20260811160000_fleet_assets_foundation installs.
 *
 * The companion file `rls-behavior-fleet.test.ts` proves the policies BEHAVE by
 * driving a real NOBYPASSRLS role at real rows. This file proves they are
 * DECLARED as written — catalog reads only, no fixture rows. Same split, and
 * same reasoning, as `rls-behavior-attention-ddl.test.ts`.
 *
 * What only a catalog test can see:
 *
 *   - `relrowsecurity`. The repo-wide gate `rls-coverage.test.ts` checks
 *     `relforcerowsecurity` and nothing else — measured:
 *     `grep -c relrowsecurity src/lib/rls-coverage.test.ts` returns 0. FORCE
 *     without ENABLE is not a configuration Postgres refuses; it is simply
 *     inert. Asserting both closes that.
 *   - The policy EXPRESSION. rls-coverage counts policies by NAME, so a policy
 *     called `tenant_isolation` with `USING (true)` passes it while isolating
 *     nothing.
 *   - The composite tenant keys `Driver_orgId_id_key` and `Vehicle_orgId_id_key`
 *     have no runtime behavior YET — nothing references them until PR 2.1. They
 *     exist so `Trip.driverId` and `VehicleMovement.vehicleId` can be declared
 *     as composite FKs at all. A behavior test cannot notice their absence; a
 *     catalog test fails the moment someone "cleans up an unused index".
 *   - The partial-unique PREDICATES. A future refactor that "simplifies"
 *     `WHERE "archivedAt" IS NULL` into a plain unique reintroduces defect class
 *     C-1 — an archived truck permanently burning its unit number — and every
 *     behavior test still passes, because no test archives a truck and then
 *     re-issues its number.
 *
 * GATING: on OWNER_URL (DATABASE_URL) ALONE, following `rls-coverage.test.ts`
 * and `rls-behavior-attention-ddl.test.ts`. This file opens exactly one
 * connection, the owner's, and never touches RLS_APP_DATABASE_URL. Gating a
 * catalog-only suite on an app role it does not use silently skips the FORCE
 * check in every owner-only environment — the mistake the attention DDL suite
 * documents having made.
 */
const OWNER_URL = process.env.DATABASE_URL?.replace(
  "sslmode=require",
  "sslmode=verify-full"
);

/** The exact expression the migration writes for both USING and WITH CHECK. */
const TENANT_EXPR = `("orgId" = current_setting('app.current_org'::text, true))`;

const FLEET_TABLES = ["Truck", "Trailer"] as const;

/**
 * Composite tenant keys. These must be TOTAL uniques — no WHERE clause — because
 * a partial index cannot back a foreign key. Two are on the new tables, two are
 * index-only additions to existing parents.
 */
const COMPOSITE_TENANT_KEYS = [
  { index: "Truck_orgId_id_key", table: "Truck" },
  { index: "Trailer_orgId_id_key", table: "Trailer" },
  { index: "Driver_orgId_id_key", table: "Driver" },
  { index: "Vehicle_orgId_id_key", table: "Vehicle" },
] as const;

/**
 * Partial uniques and their EXACT predicates as Postgres renders them back.
 * The VIN pair carries two predicates because the column is both nullable and
 * subject to the soft-delete tombstone.
 */
const PARTIAL_UNIQUES = [
  {
    index: "Truck_orgId_unitNumber_active_key",
    predicate: `WHERE ("archivedAt" IS NULL)`,
  },
  {
    index: "Trailer_orgId_unitNumber_active_key",
    predicate: `WHERE ("archivedAt" IS NULL)`,
  },
  {
    index: "Truck_orgId_vin_active_key",
    predicate: `WHERE ((vin IS NOT NULL) AND ("archivedAt" IS NULL))`,
  },
  {
    index: "Trailer_orgId_vin_active_key",
    predicate: `WHERE ((vin IS NOT NULL) AND ("archivedAt" IS NULL))`,
  },
] as const;

/** Each named CHECK and the literals its vocabulary must contain. */
const CHECK_VOCABULARIES = [
  { table: "Truck", name: "Truck_status_check", members: ["Active", "OutOfService"] },
  {
    table: "Truck",
    name: "Truck_ownershipType_check",
    members: ["Owned", "Leased", "OwnerOperator"],
  },
  { table: "Trailer", name: "Trailer_status_check", members: ["Active", "OutOfService"] },
  {
    table: "Trailer",
    name: "Trailer_trailerType_check",
    members: ["CarHauler", "Hotshot", "Flatbed", "Other"],
  },
] as const;

describe.skipIf(!OWNER_URL)("Fleet asset DDL — RLS, tenant keys, and constraints", () => {
  let owner: pg.Client;

  beforeAll(async () => {
    owner = new pg.Client({ connectionString: OWNER_URL });
    await owner.connect();
  });

  afterAll(async () => {
    await owner?.end();
  });

  it("both fleet tables have ROW LEVEL SECURITY both ENABLED and FORCED", async () => {
    const res = await owner.query<{
      relname: string;
      relrowsecurity: boolean;
      relforcerowsecurity: boolean;
    }>(
      `SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public'
          AND c.relkind = 'r'
          AND c.relname = ANY($1)`,
      [[...FLEET_TABLES]]
    );

    expect(res.rows).toHaveLength(FLEET_TABLES.length);
    for (const row of res.rows) {
      // ENABLE is what makes the policy apply to ordinary roles at all.
      expect(row.relrowsecurity, `${row.relname} relrowsecurity`).toBe(true);
      // FORCE is what subjects the TABLE OWNER too — migrations, repair scripts,
      // and any future owner-connected job.
      expect(row.relforcerowsecurity, `${row.relname} relforcerowsecurity`).toBe(true);
    }
  });

  it("each fleet table has exactly one PERMISSIVE tenant_isolation policy with the exact expressions", async () => {
    const res = await owner.query<{
      tablename: string;
      policyname: string;
      qual: string;
      with_check: string;
      cmd: string;
      permissive: string;
    }>(
      `SELECT tablename, policyname, qual, with_check, cmd, permissive
         FROM pg_policies
        WHERE schemaname = 'public'
          AND tablename = ANY($1)`,
      [[...FLEET_TABLES]]
    );

    // Exactly one per table. A SECOND permissive policy would OR its way around
    // isolation — permissive policies are combined with OR, so an added
    // `USING (true)` policy makes the tenant policy irrelevant while leaving it
    // visibly present.
    expect(res.rows).toHaveLength(FLEET_TABLES.length);
    const seen = new Set<string>();
    for (const row of res.rows) {
      expect(FLEET_TABLES).toContain(row.tablename as (typeof FLEET_TABLES)[number]);
      expect(seen.has(row.tablename), `duplicate policy row for ${row.tablename}`).toBe(false);
      seen.add(row.tablename);

      expect(row.policyname, row.tablename).toBe("tenant_isolation");
      expect(row.qual, `${row.tablename} USING`).toBe(TENANT_EXPR);
      // WITH CHECK is what stops a write INTO another tenant. A policy with a
      // correct USING and a null WITH CHECK reads safely and writes wrongly.
      expect(row.with_check, `${row.tablename} WITH CHECK`).toBe(TENANT_EXPR);
      expect(row.cmd, row.tablename).toBe("ALL");
      expect(row.permissive, row.tablename).toBe("PERMISSIVE");
    }
  });

  it("orgId is NOT NULL on both fleet tables", async () => {
    // A nullable orgId row is invisible to the tenant policy from every org —
    // it would be unreachable through the app and undeletable except as owner.
    const res = await owner.query<{ table_name: string; is_nullable: string }>(
      `SELECT table_name, is_nullable
         FROM information_schema.columns
        WHERE table_schema = 'public'
          AND column_name = 'orgId'
          AND table_name = ANY($1)`,
      [[...FLEET_TABLES]]
    );
    expect(res.rows).toHaveLength(FLEET_TABLES.length);
    for (const row of res.rows) {
      expect(row.is_nullable, row.table_name).toBe("NO");
    }
  });

  it("the orgId FK on each fleet table is (orgId) -> Organization(id) ON DELETE CASCADE", async () => {
    for (const table of FLEET_TABLES) {
      const fk = await owner.query<{
        conname: string;
        confdeltype: string;
        reftable: string;
        cols: string[];
        refcols: string[];
      }>(
        // attname is `name`, not `text`; node-pg has no parser for name[], so the
        // ::text cast is what makes these come back as real JS arrays rather than
        // the raw literal "{orgId}".
        `SELECT c.conname,
                c.confdeltype,
                c.confrelid::regclass::text AS reftable,
                (SELECT array_agg(a.attname::text ORDER BY k.ord)
                   FROM unnest(c.conkey) WITH ORDINALITY k(att, ord)
                   JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.att) AS cols,
                (SELECT array_agg(a.attname::text ORDER BY k.ord)
                   FROM unnest(c.confkey) WITH ORDINALITY k(att, ord)
                   JOIN pg_attribute a ON a.attrelid = c.confrelid AND a.attnum = k.att) AS refcols
           FROM pg_constraint c
          WHERE c.conrelid = format('public.%I', $1::text)::regclass
            AND c.contype = 'f'
            AND c.conname = $2`,
        [table, `${table}_orgId_fkey`]
      );

      expect(fk.rows, `${table}_orgId_fkey`).toHaveLength(1);
      expect(fk.rows[0].cols, table).toEqual(["orgId"]);
      expect(fk.rows[0].refcols, table).toEqual(["id"]);
      expect(fk.rows[0].reftable, table).toBe('"Organization"');
      // 'c' = CASCADE. Fleet assets are org-owned data; they die with the org,
      // unlike money and payroll history, which RESTRICT.
      expect(fk.rows[0].confdeltype, table).toBe("c");
    }
  });

  it("the four composite tenant keys exist and are TOTAL uniques", async () => {
    const res = await owner.query<{ indexname: string; indexdef: string }>(
      `SELECT indexname, indexdef
         FROM pg_indexes
        WHERE schemaname = 'public'
          AND indexname = ANY($1)`,
      [COMPOSITE_TENANT_KEYS.map((k) => k.index)]
    );

    expect(res.rows).toHaveLength(COMPOSITE_TENANT_KEYS.length);
    const byName = new Map(res.rows.map((r) => [r.indexname, r.indexdef]));

    for (const { index, table } of COMPOSITE_TENANT_KEYS) {
      const def = byName.get(index);
      expect(def, `${index} missing`).toBeDefined();
      expect(def, index).toContain(`ON public."${table}"`);
      expect(def, index).toContain("CREATE UNIQUE INDEX");
      expect(def, index).toContain(`USING btree ("orgId", id)`);
      // A partial index cannot back a foreign key. If someone adds a WHERE here
      // — even a seemingly harmless soft-delete predicate — every composite FK
      // that targets it fails to create in a later migration, at deploy time.
      expect(def, `${index} must have no WHERE clause`).not.toContain("WHERE");
    }
  });

  it("the four soft-delete uniques are PARTIAL with their exact predicates", async () => {
    const res = await owner.query<{ indexname: string; indexdef: string }>(
      `SELECT indexname, indexdef
         FROM pg_indexes
        WHERE schemaname = 'public'
          AND indexname = ANY($1)`,
      [PARTIAL_UNIQUES.map((p) => p.index)]
    );

    expect(res.rows).toHaveLength(PARTIAL_UNIQUES.length);
    const byName = new Map(res.rows.map((r) => [r.indexname, r.indexdef]));

    for (const { index, predicate } of PARTIAL_UNIQUES) {
      const def = byName.get(index);
      expect(def, `${index} missing`).toBeDefined();
      expect(def, index).toContain("CREATE UNIQUE INDEX");
      // C-1: without the predicate, an archived asset burns its unit number (or
      // VIN) forever and the org can never re-issue it.
      expect(def, `${index} predicate`).toContain(predicate);
    }
  });

  it("each named CHECK constraint carries its full vocabulary", async () => {
    for (const { table, name, members } of CHECK_VOCABULARIES) {
      const res = await owner.query<{ def: string }>(
        `SELECT pg_get_constraintdef(c.oid) AS def
           FROM pg_constraint c
          WHERE c.conrelid = format('public.%I', $1::text)::regclass
            AND c.contype = 'c'
            AND c.conname = $2`,
        [table, name]
      );
      expect(res.rows, `${name} missing`).toHaveLength(1);
      // Postgres rewrites `IN (...)` as `= ANY (ARRAY[...])`, so assert
      // membership rather than the literal source text.
      for (const member of members) {
        expect(res.rows[0].def, `${name} must allow '${member}'`).toContain(`'${member}'`);
      }
    }
  });

  it("the numeric guard CHECKs are present", async () => {
    const expected = [
      { table: "Trailer", name: "Trailer_capacity_check" },
      { table: "Trailer", name: "Trailer_weight_check" },
      { table: "Truck", name: "Truck_odometer_check" },
    ];
    for (const { table, name } of expected) {
      const res = await owner.query<{ def: string }>(
        `SELECT pg_get_constraintdef(c.oid) AS def
           FROM pg_constraint c
          WHERE c.conrelid = format('public.%I', $1::text)::regclass
            AND c.contype = 'c'
            AND c.conname = $2`,
        [table, name]
      );
      expect(res.rows, `${name} missing`).toHaveLength(1);
    }
  });
});
