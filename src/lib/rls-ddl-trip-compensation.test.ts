import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";

const OWNER_URL = process.env.DATABASE_URL?.replace(
  "sslmode=require",
  "sslmode=verify-full"
);
const TENANT_EXPR = `("orgId" = current_setting('app.current_org'::text, true))`;
const TABLES = [
  "DriverCompensationPolicy",
  "TripCompensation",
  "TripCompensationLoad",
] as const;
const FK_SHAPES = [
  { table: "DriverCompensationPolicy", name: "DriverCompensationPolicy_orgId_fkey", cols: 1, del: "c" },
  { table: "DriverCompensationPolicy", name: "DriverCompensationPolicy_driver_fkey", cols: 2, del: "r" },
  { table: "TripCompensation", name: "TripCompensation_orgId_fkey", cols: 1, del: "c" },
  { table: "TripCompensation", name: "TripCompensation_trip_fkey", cols: 2, del: "r" },
  { table: "TripCompensation", name: "TripCompensation_policy_fkey", cols: 2, del: "r" },
  { table: "TripCompensationLoad", name: "TripCompensationLoad_orgId_fkey", cols: 1, del: "c" },
  { table: "TripCompensationLoad", name: "TripCompensationLoad_compensation_fkey", cols: 2, del: "c" },
  { table: "TripCompensationLoad", name: "TripCompensationLoad_load_fkey", cols: 2, del: "r" },
] as const;

describe.skipIf(!OWNER_URL)("RLS DDL — Trip compensation", () => {
  let db: pg.Client;

  beforeAll(async () => {
    db = new pg.Client({ connectionString: OWNER_URL });
    await db.connect();
  });

  afterAll(async () => {
    if (db) await db.end();
  });

  it.each(TABLES)("%s enables and forces RLS with one exact policy", async (table) => {
    const catalog = await db.query<{ enabled: boolean; forced: boolean }>(
      `SELECT relrowsecurity AS enabled, relforcerowsecurity AS forced
         FROM pg_class
        WHERE oid = format('public.%I', $1::text)::regclass`,
      [table]
    );
    expect(catalog.rows).toEqual([{ enabled: true, forced: true }]);

    const policies = await db.query<{ polname: string; qual: string; withcheck: string }>(
      `SELECT p.polname,
              pg_get_expr(p.polqual, p.polrelid) AS qual,
              pg_get_expr(p.polwithcheck, p.polrelid) AS withcheck
         FROM pg_policy p
        WHERE p.polrelid = format('public.%I', $1::text)::regclass`,
      [table]
    );
    expect(policies.rows).toEqual([
      { polname: "tenant_isolation", qual: TENANT_EXPR, withcheck: TENANT_EXPR },
    ]);
  });

  it.each(TABLES)("%s has a required orgId", async (table) => {
    const result = await db.query<{ is_nullable: string }>(
      `SELECT is_nullable
         FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = $1 AND column_name = 'orgId'`,
      [table]
    );
    expect(result.rows).toEqual([{ is_nullable: "NO" }]);
  });

  it.each(FK_SHAPES)(
    "$name is a $cols-column FK with delete action $del",
    async ({ table, name, cols, del }) => {
      const result = await db.query<{ cols: number; confdeltype: string; firstcol: string }>(
        `SELECT array_length(c.conkey, 1) AS cols, c.confdeltype, a.attname AS firstcol
           FROM pg_constraint c
           JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
          WHERE c.conrelid = format('public.%I', $1::text)::regclass
            AND c.contype = 'f' AND c.conname = $2`,
        [table, name]
      );
      expect(result.rows).toHaveLength(1);
      expect(Number(result.rows[0].cols)).toBe(cols);
      expect(result.rows[0].confdeltype).toBe(del);
      expect(result.rows[0].firstcol).toBe("orgId");
    }
  );

  it.each([
    ["DriverCompensationPolicy_active_scope_key", `"effectiveTo" IS NULL`],
    ["TripCompensation_active_trip_key", `status <> 'Voided'::text`],
    ["TripCompensationLoad_active_load_key", `"voidedAt" IS NULL`],
  ])("%s remains a partial unique", async (index, predicate) => {
    const result = await db.query<{ unique: boolean; predicate: string | null }>(
      `SELECT i.indisunique AS unique, pg_get_expr(i.indpred, i.indrelid) AS predicate
         FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
        WHERE c.relname = $1`,
      [index]
    );
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0].unique).toBe(true);
    expect(result.rows[0].predicate).toContain(predicate);
  });
});
