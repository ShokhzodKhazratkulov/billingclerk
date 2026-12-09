import { describe, it, expect, beforeAll, afterAll } from "vitest";
import pg from "pg";

/**
 * DDL-DECLARATION proof for the compliance document spine (FND-1) —
 * ComplianceDoc and ComplianceDocVersion. Modeled on rls-ddl-fleet.test.ts.
 *
 * The companion file rls-behavior-compliance.test.ts proves the policies
 * BEHAVE by driving a real NOBYPASSRLS role at real rows. This file proves
 * they are DECLARED as written — catalog reads only, no fixture rows.
 *
 * What only a catalog test can see:
 *   - relrowsecurity (rls-coverage.test.ts checks only relforcerowsecurity).
 *   - the policy EXPRESSION (rls-coverage counts policies by NAME).
 *   - the composite tenant key ComplianceDoc_orgId_id_key and
 *     ComplianceDoc_orgId_id_docClass_key — the latter has no runtime
 *     behavior a functional test would notice missing; a catalog test fails
 *     the moment someone "cleans up an unused index".
 *   - the five partial-unique PREDICATES (C-1) — a future "simplification"
 *     to a plain unique reintroduces the archived-slot-burns-forever bug and
 *     no functional test that never archives a slot would notice.
 *
 * GATING: on OWNER_URL (DATABASE_URL) ALONE, following rls-coverage.test.ts
 * and rls-ddl-fleet.test.ts. Never touches RLS_APP_DATABASE_URL.
 */
const OWNER_URL = process.env.DATABASE_URL?.replace("sslmode=require", "sslmode=verify-full");

const TENANT_EXPR = `("orgId" = current_setting('app.current_org'::text, true))`;
// FND-2 (spec §8.14): ComplianceAlertSent shares the house RLS shape (FORCE +
// one tenant_isolation policy, no FOR clause) — added here so the two
// generic checks below (FORCE RLS, exactly-one-policy) cover it automatically.
const COMPLIANCE_TABLES = ["ComplianceDoc", "ComplianceDocVersion", "ComplianceAlertSent"] as const;

const COMPOSITE_TENANT_KEYS = [
  { index: "ComplianceDoc_orgId_id_key", table: "ComplianceDoc" },
  { index: "ComplianceDoc_orgId_id_docClass_key", table: "ComplianceDoc" },
  { index: "ComplianceDocVersion_orgId_id_key", table: "ComplianceDocVersion" },
] as const;

const PARTIAL_UNIQUES = [
  {
    index: "ComplianceDoc_driver_category_active_key",
    predicate: `WHERE (("archivedAt" IS NULL) AND ("subjectType" = 'Driver'::text))`,
  },
  {
    index: "ComplianceDoc_truck_category_active_key",
    predicate: `WHERE (("archivedAt" IS NULL) AND ("subjectType" = 'Truck'::text))`,
  },
  {
    index: "ComplianceDoc_trailer_category_active_key",
    predicate: `WHERE (("archivedAt" IS NULL) AND ("subjectType" = 'Trailer'::text))`,
  },
  {
    index: "ComplianceDoc_org_category_active_key",
    predicate: `WHERE (("archivedAt" IS NULL) AND ("subjectType" = 'Org'::text))`,
  },
  {
    index: "ComplianceDocVersion_doc_current_key",
    predicate: `WHERE ("supersededAt" IS NULL)`,
  },
] as const;

const CHECK_VOCABULARIES = [
  { table: "ComplianceDoc", name: "ComplianceDoc_subjectType_check", members: ["Driver", "Truck", "Trailer", "Org"] },
  { table: "ComplianceDocVersion", name: "ComplianceDocVersion_cdlClass_check", members: ["A", "B", "C"] },
] as const;

describe.skipIf(!OWNER_URL)("Compliance spine DDL — RLS, tenant keys, and constraints", () => {
  let owner: pg.Client;

  beforeAll(async () => {
    owner = new pg.Client({ connectionString: OWNER_URL });
    await owner.connect();
  });

  afterAll(async () => {
    await owner?.end();
  });

  it("both compliance tables have ROW LEVEL SECURITY both ENABLED and FORCED", async () => {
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
      [[...COMPLIANCE_TABLES]]
    );
    expect(res.rows).toHaveLength(COMPLIANCE_TABLES.length);
    for (const row of res.rows) {
      expect(row.relrowsecurity, `${row.relname} relrowsecurity`).toBe(true);
      expect(row.relforcerowsecurity, `${row.relname} relforcerowsecurity`).toBe(true);
    }
  });

  it("each compliance table has exactly one PERMISSIVE tenant_isolation policy with the exact expressions", async () => {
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
      [[...COMPLIANCE_TABLES]]
    );
    expect(res.rows).toHaveLength(COMPLIANCE_TABLES.length);
    const seen = new Set<string>();
    for (const row of res.rows) {
      expect(COMPLIANCE_TABLES).toContain(row.tablename as (typeof COMPLIANCE_TABLES)[number]);
      expect(seen.has(row.tablename), `duplicate policy row for ${row.tablename}`).toBe(false);
      seen.add(row.tablename);
      expect(row.policyname, row.tablename).toBe("tenant_isolation");
      expect(row.qual, `${row.tablename} USING`).toBe(TENANT_EXPR);
      expect(row.with_check, `${row.tablename} WITH CHECK`).toBe(TENANT_EXPR);
      expect(row.cmd, row.tablename).toBe("ALL");
      expect(row.permissive, row.tablename).toBe("PERMISSIVE");
    }
  });

  it("orgId is NOT NULL on both compliance tables", async () => {
    const res = await owner.query<{ table_name: string; is_nullable: string }>(
      `SELECT table_name, is_nullable
         FROM information_schema.columns
        WHERE table_schema = 'public'
          AND column_name = 'orgId'
          AND table_name = ANY($1)`,
      [[...COMPLIANCE_TABLES]]
    );
    expect(res.rows).toHaveLength(COMPLIANCE_TABLES.length);
    for (const row of res.rows) {
      expect(row.is_nullable, row.table_name).toBe("NO");
    }
  });

  it("the orgId FK on each compliance table is (orgId) -> Organization(id) ON DELETE CASCADE", async () => {
    for (const table of COMPLIANCE_TABLES) {
      const fk = await owner.query<{ confdeltype: string; reftable: string }>(
        `SELECT c.confdeltype, c.confrelid::regclass::text AS reftable
           FROM pg_constraint c
          WHERE c.conrelid = format('public.%I', $1::text)::regclass
            AND c.contype = 'f'
            AND c.conname = $2`,
        [table, `${table}_orgId_fkey`]
      );
      expect(fk.rows, `${table}_orgId_fkey`).toHaveLength(1);
      expect(fk.rows[0].reftable, table).toBe('"Organization"');
      expect(fk.rows[0].confdeltype, table).toBe("c");
    }
  });

  it("the Driver/Truck/Trailer subject FKs on ComplianceDoc are RESTRICT, not CASCADE (F-1)", async () => {
    for (const [conname, subjectTable] of [
      ["ComplianceDoc_orgId_driverId_fkey", '"Driver"'],
      ["ComplianceDoc_orgId_truckId_fkey", '"Truck"'],
      ["ComplianceDoc_orgId_trailerId_fkey", '"Trailer"'],
    ] as const) {
      const fk = await owner.query<{ confdeltype: string; reftable: string }>(
        `SELECT c.confdeltype, c.confrelid::regclass::text AS reftable
           FROM pg_constraint c
          WHERE c.conrelid = 'public."ComplianceDoc"'::regclass
            AND c.contype = 'f'
            AND c.conname = $1`,
        [conname]
      );
      expect(fk.rows, conname).toHaveLength(1);
      expect(fk.rows[0].reftable, conname).toBe(subjectTable);
      // 'r' = RESTRICT. The whole point of F-1: a DQ file is retention, not
      // profile data — it must NOT go with the driver/truck/trailer.
      expect(fk.rows[0].confdeltype, conname).toBe("r");
    }
  });

  it("the docClass-carrying FK from ComplianceDocVersion to ComplianceDoc is CASCADE", async () => {
    const fk = await owner.query<{ confdeltype: string }>(
      `SELECT c.confdeltype
         FROM pg_constraint c
        WHERE c.conrelid = 'public."ComplianceDocVersion"'::regclass
          AND c.contype = 'f'
          AND c.conname = 'ComplianceDocVersion_orgId_docId_docClass_fkey'`
    );
    expect(fk.rows).toHaveLength(1);
    expect(fk.rows[0].confdeltype).toBe("c");
  });

  it("the composite tenant keys exist and are TOTAL uniques (no WHERE clause)", async () => {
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
      expect(def, `${index} must have no WHERE clause`).not.toContain("WHERE");
    }
  });

  it("the five partial uniques are PARTIAL with their exact predicates (C-1)", async () => {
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
      for (const member of members) {
        expect(res.rows[0].def, `${name} must allow '${member}'`).toContain(`'${member}'`);
      }
    }
  });

  it("the catalog CHECK is present and non-trivial (the full triple list is asserted by compliance-catalog-lockstep.test.ts, not here)", async () => {
    const res = await owner.query<{ def: string }>(
      `SELECT pg_get_constraintdef(c.oid) AS def
         FROM pg_constraint c
        WHERE c.conrelid = 'public."ComplianceDoc"'::regclass
          AND c.contype = 'c'
          AND c.conname = 'ComplianceDoc_catalog_check'`
    );
    expect(res.rows).toHaveLength(1);
    expect(res.rows[0].def).toContain("Driver");
    expect(res.rows[0].def).toContain("Org");
  });

  it("ComplianceAlertSent's (orgId, docVersionId, leadDays) unique is FULL, not partial (no tombstone, so C-1's partial-unique rule does not apply)", async () => {
    const res = await owner.query<{ indexdef: string }>(
      `SELECT indexdef FROM pg_indexes
        WHERE schemaname = 'public'
          AND indexname = 'ComplianceAlertSent_orgId_docVersionId_leadDays_key'`
    );
    expect(res.rows).toHaveLength(1);
    expect(res.rows[0].indexdef).toContain("CREATE UNIQUE INDEX");
    expect(res.rows[0].indexdef).not.toContain("WHERE");
  });

  it("ComplianceAlertSent's composite tenant FK is (orgId, docVersionId) -> ComplianceDocVersion(orgId, id) ON DELETE CASCADE", async () => {
    const fk = await owner.query<{ confdeltype: string; reftable: string }>(
      `SELECT c.confdeltype, c.confrelid::regclass::text AS reftable
         FROM pg_constraint c
        WHERE c.conrelid = 'public."ComplianceAlertSent"'::regclass
          AND c.contype = 'f'
          AND c.conname = 'ComplianceAlertSent_orgId_docVersionId_fkey'`
    );
    expect(fk.rows).toHaveLength(1);
    expect(fk.rows[0].reftable).toBe('"ComplianceDocVersion"');
    expect(fk.rows[0].confdeltype).toBe("c");
  });
});
