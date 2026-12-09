import { describe, it, expect, beforeAll, afterAll } from "vitest";
import pg from "pg";

/**
 * DDL-DECLARATION proof for the claims spine (SAF-4a, spec §8.15) — Claim,
 * ClaimDamageLink, ClaimCost. Modeled on rls-ddl-compliance.test.ts; its own
 * file so trees 2/3 never collide on a shared fixture. Catalog reads only.
 *
 * What only a catalog test can see: relrowsecurity + relforcerowsecurity,
 * the policy EXPRESSION, the composite tenant keys (incl. the one
 * LoadInspection never had), the two partial-unique PREDICATES (C-1), the
 * five CHECK vocabularies, and the RESTRICT/CASCADE actions plan F-6 rests on.
 *
 * GATING: OWNER_URL (DATABASE_URL) alone.
 */
const OWNER_URL = process.env.DATABASE_URL?.replace("sslmode=require", "sslmode=verify-full");
const TENANT_EXPR = `("orgId" = current_setting('app.current_org'::text, true))`;
const CLAIM_TABLES = ["Claim", "ClaimDamageLink", "ClaimCost"] as const;

const COMPOSITE_TENANT_KEYS = [
  { index: "Claim_orgId_id_key", table: "Claim" },
  { index: "ClaimDamageLink_orgId_id_key", table: "ClaimDamageLink" },
  { index: "ClaimDamageLink_orgId_claimId_damageId_key", table: "ClaimDamageLink" },
  { index: "ClaimCost_orgId_id_key", table: "ClaimCost" },
  { index: "LoadInspection_orgId_id_key", table: "LoadInspection" },
] as const;

const PARTIAL_UNIQUES = [
  { index: "Claim_orgId_claimNumber_active_key", predicate: `WHERE ("voidedAt" IS NULL)` },
  { index: "Claim_orgId_createRequestId_key", predicate: `WHERE ("createRequestId" IS NOT NULL)` },
] as const;

const CHECK_VOCABULARIES = [
  { table: "Claim", name: "Claim_claimType_check", members: ["CargoDamage", "PhysicalDamage", "Liability", "WorkersComp", "Other"] },
  { table: "Claim", name: "Claim_status_check", members: ["Open", "Submitted", "Approved", "Denied", "Closed", "Voided"] },
  { table: "ClaimCost", name: "ClaimCost_category_check", members: ["Repair", "Diminution", "Tow", "Storage", "Legal", "Deductible", "Other"] },
  { table: "ClaimCost", name: "ClaimCost_direction_check", members: ["Cost", "Recovery"] },
  { table: "ClaimDamageLink", name: "ClaimDamageLink_phase_check", members: ["Pickup", "Delivery"] },
] as const;

const RESTRICT_FKS = [
  ["Claim", "Claim_orgId_orderId_fkey", '"Order"'],
  ["Claim", "Claim_orgId_loadId_fkey", '"Load"'],
  ["Claim", "Claim_orgId_vehicleId_fkey", '"Vehicle"'],
  ["Claim", "Claim_orgId_inspectionId_fkey", '"LoadInspection"'],
  ["Claim", "Claim_orgId_driverId_fkey", '"Driver"'],
  ["Claim", "Claim_orgId_truckId_fkey", '"Truck"'],
  ["Claim", "Claim_orgId_trailerId_fkey", '"Trailer"'],
  ["Claim", "Claim_orgId_customerId_fkey", '"Customer"'],
  ["ClaimDamageLink", "ClaimDamageLink_orgId_damageId_fkey", '"InspectionDamage"'],
  ["ClaimDamageLink", "ClaimDamageLink_orgId_vehicleId_fkey", '"Vehicle"'],
] as const;

describe.skipIf(!OWNER_URL)("Claims spine DDL — RLS, tenant keys, and constraints", () => {
  let owner: pg.Client;
  beforeAll(async () => {
    owner = new pg.Client({ connectionString: OWNER_URL });
    await owner.connect();
  });
  afterAll(async () => {
    await owner?.end();
  });

  it("all three claim tables have ROW LEVEL SECURITY both ENABLED and FORCED", async () => {
    const res = await owner.query<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>(
      `SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname = ANY($1)`,
      [[...CLAIM_TABLES]]
    );
    expect(res.rows).toHaveLength(CLAIM_TABLES.length);
    for (const row of res.rows) {
      expect(row.relrowsecurity, `${row.relname} relrowsecurity`).toBe(true);
      expect(row.relforcerowsecurity, `${row.relname} relforcerowsecurity`).toBe(true);
    }
  });

  it("each claim table has exactly one PERMISSIVE tenant_isolation policy (FOR ALL) with the house expressions", async () => {
    const res = await owner.query<{ tablename: string; policyname: string; qual: string; with_check: string; cmd: string; permissive: string }>(
      `SELECT tablename, policyname, qual, with_check, cmd, permissive FROM pg_policies WHERE schemaname = 'public' AND tablename = ANY($1)`,
      [[...CLAIM_TABLES]]
    );
    expect(res.rows).toHaveLength(CLAIM_TABLES.length);
    const seen = new Set<string>();
    for (const row of res.rows) {
      expect(seen.has(row.tablename)).toBe(false);
      seen.add(row.tablename);
      expect(row.policyname).toBe("tenant_isolation");
      expect(row.qual, `${row.tablename} USING`).toBe(TENANT_EXPR);
      expect(row.with_check, `${row.tablename} WITH CHECK`).toBe(TENANT_EXPR);
      expect(row.cmd).toBe("ALL");
      expect(row.permissive).toBe("PERMISSIVE");
    }
  });

  it("orgId is NOT NULL and (orgId) -> Organization(id) is ON DELETE CASCADE on all three", async () => {
    const cols = await owner.query<{ table_name: string; is_nullable: string }>(
      `SELECT table_name, is_nullable FROM information_schema.columns WHERE table_schema = 'public' AND column_name = 'orgId' AND table_name = ANY($1)`,
      [[...CLAIM_TABLES]]
    );
    expect(cols.rows).toHaveLength(CLAIM_TABLES.length);
    for (const row of cols.rows) expect(row.is_nullable, row.table_name).toBe("NO");
    for (const table of CLAIM_TABLES) {
      const fk = await owner.query<{ confdeltype: string; reftable: string }>(
        `SELECT c.confdeltype, c.confrelid::regclass::text AS reftable FROM pg_constraint c
          WHERE c.conrelid = format('public.%I', $1::text)::regclass AND c.contype = 'f' AND c.conname = $2`,
        [table, `${table}_orgId_fkey`]
      );
      expect(fk.rows, `${table}_orgId_fkey`).toHaveLength(1);
      expect(fk.rows[0].reftable).toBe('"Organization"');
      expect(fk.rows[0].confdeltype).toBe("c");
    }
  });

  it("every subject FK is a composite (orgId, x) RESTRICT — the evidence side included (plan F-6)", async () => {
    for (const [table, conname, reftable] of RESTRICT_FKS) {
      const fk = await owner.query<{ confdeltype: string; reftable: string; cols: number }>(
        `SELECT c.confdeltype, c.confrelid::regclass::text AS reftable, array_length(c.conkey, 1) AS cols FROM pg_constraint c
          WHERE c.conrelid = format('public.%I', $1::text)::regclass AND c.contype = 'f' AND c.conname = $2`,
        [table, conname]
      );
      expect(fk.rows, conname).toHaveLength(1);
      expect(fk.rows[0].reftable, conname).toBe(reftable);
      expect(fk.rows[0].confdeltype, `${conname} must be RESTRICT`).toBe("r");
      expect(Number(fk.rows[0].cols), `${conname} must be composite`).toBe(2);
    }
  });

  it("the owner side is CASCADE: ClaimDamageLink.claim and ClaimCost.claim", async () => {
    for (const [table, conname] of [["ClaimDamageLink", "ClaimDamageLink_orgId_claimId_fkey"], ["ClaimCost", "ClaimCost_orgId_claimId_fkey"]] as const) {
      const fk = await owner.query<{ confdeltype: string; reftable: string }>(
        `SELECT c.confdeltype, c.confrelid::regclass::text AS reftable FROM pg_constraint c
          WHERE c.conrelid = format('public.%I', $1::text)::regclass AND c.contype = 'f' AND c.conname = $2`,
        [table, conname]
      );
      expect(fk.rows, conname).toHaveLength(1);
      expect(fk.rows[0].reftable).toBe('"Claim"');
      expect(fk.rows[0].confdeltype).toBe("c");
    }
  });

  it("the composite tenant keys exist and are TOTAL uniques (no WHERE) — including the LoadInspection key this tree added", async () => {
    const res = await owner.query<{ indexname: string; indexdef: string }>(
      `SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' AND indexname = ANY($1)`,
      [COMPOSITE_TENANT_KEYS.map((k) => k.index)]
    );
    expect(res.rows).toHaveLength(COMPOSITE_TENANT_KEYS.length);
    const byName = new Map(res.rows.map((r) => [r.indexname, r.indexdef]));
    for (const { index, table } of COMPOSITE_TENANT_KEYS) {
      const def = byName.get(index);
      expect(def, `${index} missing`).toBeDefined();
      expect(def).toContain(`ON public."${table}"`);
      expect(def).toContain("CREATE UNIQUE INDEX");
      expect(def, `${index} must have no WHERE clause`).not.toContain("WHERE");
    }
  });

  it("the two partial uniques are PARTIAL with their exact predicates (C-1)", async () => {
    const res = await owner.query<{ indexname: string; indexdef: string }>(
      `SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' AND indexname = ANY($1)`,
      [PARTIAL_UNIQUES.map((p) => p.index)]
    );
    expect(res.rows).toHaveLength(PARTIAL_UNIQUES.length);
    const byName = new Map(res.rows.map((r) => [r.indexname, r.indexdef]));
    for (const { index, predicate } of PARTIAL_UNIQUES) {
      const def = byName.get(index);
      expect(def, `${index} missing`).toBeDefined();
      expect(def).toContain("CREATE UNIQUE INDEX");
      expect(def, `${index} predicate`).toContain(predicate);
    }
  });

  it("each named CHECK constraint carries its full vocabulary, and the adjudication/void/evidence/money CHECKs exist", async () => {
    for (const { table, name, members } of CHECK_VOCABULARIES) {
      const res = await owner.query<{ def: string }>(
        `SELECT pg_get_constraintdef(c.oid) AS def FROM pg_constraint c WHERE c.conrelid = format('public.%I', $1::text)::regclass AND c.contype = 'c' AND c.conname = $2`,
        [table, name]
      );
      expect(res.rows, `${name} missing`).toHaveLength(1);
      for (const member of members) expect(res.rows[0].def, `${name} must allow '${member}'`).toContain(`'${member}'`);
    }
    for (const name of ["Claim_adjudication_check", "Claim_void_check", "Claim_evidence_check", "Claim_money_check", "ClaimCost_amount_check", "ClaimCost_void_check"]) {
      const res = await owner.query<{ def: string }>(
        `SELECT pg_get_constraintdef(c.oid) AS def FROM pg_constraint c WHERE c.contype = 'c' AND c.conname = $1`,
        [name]
      );
      expect(res.rows, `${name} missing`).toHaveLength(1);
    }
  });
});
