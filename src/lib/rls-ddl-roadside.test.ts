import { describe, it, expect, beforeAll, afterAll } from "vitest";
import pg from "pg";

/**
 * DDL-DECLARATION proof for the roadside register (SAF-5, ARCH-SPEC-tree2
 * §8.14) — RoadsideInspection and RoadsideViolation. The
 * rls-ddl-compliance.test.ts shape; a NEW file so tree 3 never edits the
 * same COMPLIANCE_TABLES constant. Catalog reads only, no fixture rows:
 * relrowsecurity AND relforcerowsecurity, exactly one PERMISSIVE
 * tenant_isolation policy per table with the exact expressions, the
 * composite tenant keys, the PARTIAL reportNumber unique's predicate (C-1),
 * all nine CHECK names, and every FK's referential action from
 * pg_constraint — 'r' for the four subject FKs, 'c' for the three cascades,
 * and 'n' with confdelsetcols = the single attnum of tripId/loadId for the
 * two COLUMN-LIST SET NULLs (the C-28 catalog proof that covers loadId).
 *
 * GATING: DATABASE_URL (owner) alone. Falsified by DROP POLICY
 * tenant_isolation ON "RoadsideViolation" on the fork → red.
 */
const OWNER_URL = process.env.DATABASE_URL?.replace("sslmode=require", "sslmode=verify-full");
const TENANT_EXPR = `("orgId" = current_setting('app.current_org'::text, true))`;
const TABLES = ["RoadsideInspection", "RoadsideViolation"] as const;
const CHECKS: Record<(typeof TABLES)[number], string[]> = {
  RoadsideInspection: [
    "RoadsideInspection_level_check",
    "RoadsideInspection_driver_required_check",
    "RoadsideInspection_status_check",
    "RoadsideInspection_certification_stamp_check",
    "RoadsideInspection_inspectionTime_check",
    "RoadsideInspection_rollup_check",
    "RoadsideInspection_text_check",
  ],
  RoadsideViolation: [
    "RoadsideViolation_unitType_check",
    "RoadsideViolation_fineCents_check",
    "RoadsideViolation_correction_check",
    "RoadsideViolation_text_check",
  ],
};

describe.skipIf(!OWNER_URL)("Roadside register DDL — RLS, tenant keys, constraints, referential actions", () => {
  let owner: pg.Client;
  beforeAll(async () => {
    owner = new pg.Client({ connectionString: OWNER_URL });
    await owner.connect();
  });
  afterAll(async () => {
    await owner?.end();
  });

  it("both tables have ROW LEVEL SECURITY both ENABLED and FORCED", async () => {
    const res = await owner.query<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>(
      `SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname = ANY($1)`,
      [[...TABLES]]
    );
    expect(res.rows).toHaveLength(TABLES.length);
    for (const row of res.rows) {
      expect(row.relrowsecurity, `${row.relname} relrowsecurity`).toBe(true);
      expect(row.relforcerowsecurity, `${row.relname} relforcerowsecurity`).toBe(true);
    }
  });

  it("each table has exactly one PERMISSIVE tenant_isolation policy, cmd ALL, with the exact USING / WITH CHECK", async () => {
    const res = await owner.query<{ tablename: string; policyname: string; qual: string; with_check: string; cmd: string; permissive: string }>(
      `SELECT tablename, policyname, qual, with_check, cmd, permissive FROM pg_policies WHERE schemaname = 'public' AND tablename = ANY($1)`,
      [[...TABLES]]
    );
    expect(res.rows).toHaveLength(TABLES.length);
    for (const row of res.rows) {
      expect(row.policyname, row.tablename).toBe("tenant_isolation");
      expect(row.qual, `${row.tablename} USING`).toBe(TENANT_EXPR);
      expect(row.with_check, `${row.tablename} WITH CHECK`).toBe(TENANT_EXPR);
      expect(row.cmd, row.tablename).toBe("ALL");
      expect(row.permissive, row.tablename).toBe("PERMISSIVE");
    }
  });

  it("orgId is NOT NULL on both tables and the orgId FK is → Organization(id) ON DELETE CASCADE", async () => {
    const cols = await owner.query<{ table_name: string; is_nullable: string }>(
      `SELECT table_name, is_nullable FROM information_schema.columns WHERE table_schema = 'public' AND column_name = 'orgId' AND table_name = ANY($1)`,
      [[...TABLES]]
    );
    expect(cols.rows).toHaveLength(2);
    for (const row of cols.rows) expect(row.is_nullable, row.table_name).toBe("NO");
    for (const table of TABLES) {
      const fk = await owner.query<{ confdeltype: string; reftable: string }>(
        `SELECT c.confdeltype, c.confrelid::regclass::text AS reftable FROM pg_constraint c WHERE c.conrelid = format('public.%I', $1::text)::regclass AND c.contype = 'f' AND c.conname = $2`,
        [table, `${table}_orgId_fkey`]
      );
      expect(fk.rows, `${table}_orgId_fkey`).toHaveLength(1);
      expect(fk.rows[0].reftable).toBe('"Organization"');
      expect(fk.rows[0].confdeltype).toBe("c");
    }
  });

  it("the four subject FKs are RESTRICT ('r'); the violation→inspection FK is CASCADE ('c')", async () => {
    for (const [conname, reftable] of [
      ["RoadsideInspection_orgId_driverId_fkey", '"Driver"'],
      ["RoadsideInspection_orgId_coDriverId_fkey", '"Driver"'],
      ["RoadsideInspection_orgId_truckId_fkey", '"Truck"'],
      ["RoadsideInspection_orgId_trailerId_fkey", '"Trailer"'],
    ] as const) {
      const fk = await owner.query<{ confdeltype: string; reftable: string }>(
        `SELECT c.confdeltype, c.confrelid::regclass::text AS reftable FROM pg_constraint c WHERE c.conrelid = 'public."RoadsideInspection"'::regclass AND c.contype = 'f' AND c.conname = $1`,
        [conname]
      );
      expect(fk.rows, conname).toHaveLength(1);
      expect(fk.rows[0].reftable, conname).toBe(reftable);
      expect(fk.rows[0].confdeltype, conname).toBe("r");
    }
    const child = await owner.query<{ confdeltype: string }>(
      `SELECT c.confdeltype FROM pg_constraint c WHERE c.conrelid = 'public."RoadsideViolation"'::regclass AND c.contype = 'f' AND c.conname = 'RoadsideViolation_orgId_inspectionId_fkey'`
    );
    expect(child.rows).toHaveLength(1);
    expect(child.rows[0].confdeltype).toBe("c");
  });

  it("tripId and loadId FKs are SET NULL ('n') with confdelsetcols = the SINGLE attnum of the pointer column (C-28 column-list form — covers loadId)", async () => {
    for (const [conname, column] of [
      ["RoadsideInspection_orgId_tripId_fkey", "tripId"],
      ["RoadsideInspection_orgId_loadId_fkey", "loadId"],
    ] as const) {
      const fk = await owner.query<{ confdeltype: string; setcols: number[] | null; attnum: number }>(
        `SELECT c.confdeltype, c.confdelsetcols AS setcols,
                (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = c.conrelid AND a.attname = $2) AS attnum
           FROM pg_constraint c WHERE c.conrelid = 'public."RoadsideInspection"'::regclass AND c.contype = 'f' AND c.conname = $1`,
        [conname, column]
      );
      expect(fk.rows, conname).toHaveLength(1);
      expect(fk.rows[0].confdeltype, conname).toBe("n");
      expect(fk.rows[0].setcols, `${conname} confdelsetcols`).toEqual([fk.rows[0].attnum]);
    }
  });

  it("the composite tenant keys exist and are TOTAL uniques; the reportNumber unique is PARTIAL on archivedAt IS NULL (C-1)", async () => {
    const res = await owner.query<{ indexname: string; indexdef: string }>(
      `SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' AND indexname = ANY($1)`,
      [["RoadsideInspection_orgId_id_key", "RoadsideViolation_orgId_id_key", "RoadsideInspection_orgId_reportNumber_active_key"]]
    );
    const byName = new Map(res.rows.map((r) => [r.indexname, r.indexdef]));
    for (const index of ["RoadsideInspection_orgId_id_key", "RoadsideViolation_orgId_id_key"]) {
      expect(byName.get(index), index).toContain("CREATE UNIQUE INDEX");
      expect(byName.get(index), index).not.toContain("WHERE");
    }
    const partial = byName.get("RoadsideInspection_orgId_reportNumber_active_key");
    expect(partial).toContain("CREATE UNIQUE INDEX");
    expect(partial).toContain(`WHERE ("archivedAt" IS NULL)`);
  });

  it("all eleven CHECK constraints are present by name", async () => {
    for (const table of TABLES) {
      const res = await owner.query<{ conname: string }>(
        `SELECT c.conname FROM pg_constraint c WHERE c.conrelid = format('public.%I', $1::text)::regclass AND c.contype = 'c'`,
        [table]
      );
      const names = res.rows.map((r) => r.conname).sort();
      expect(names, table).toEqual([...CHECKS[table]].sort());
    }
  });

  it("the status / unitType CHECKs carry the full vocabulary and the stamp CHECK references all three stamp columns", async () => {
    const def = async (table: string, name: string) =>
      (await owner.query<{ def: string }>(`SELECT pg_get_constraintdef(c.oid) AS def FROM pg_constraint c WHERE c.conrelid = format('public.%I', $1::text)::regclass AND c.conname = $2`, [table, name])).rows[0]?.def ?? "";
    const status = await def("RoadsideInspection", "RoadsideInspection_status_check");
    for (const m of ["Open", "CorrectionCertified", "Closed"]) expect(status).toContain(`'${m}'`);
    const unit = await def("RoadsideViolation", "RoadsideViolation_unitType_check");
    for (const m of ["Driver", "Truck", "Trailer"]) expect(unit).toContain(`'${m}'`);
    const stamp = await def("RoadsideInspection", "RoadsideInspection_certification_stamp_check");
    for (const col of ["correctedAt", "certifiedByEmail", "certificationNote"]) expect(stamp).toContain(col);
  });
});
