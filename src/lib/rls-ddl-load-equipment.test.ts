import { describe, it, expect, beforeAll, afterAll } from "vitest";
import pg from "pg";

/**
 * DDL proof for PR 1.3 — `Load.truckId` / `Load.trailerId`, installed by
 * migration 20260811220000_load_equipment_assignment.
 *
 * Small suite, one job: prove the two new foreign keys are COMPOSITE.
 *
 * This is not ceremony. PostgreSQL referential-integrity checks ALWAYS run with
 * row security disabled, so a single-column FK from Load to Truck is satisfiable
 * ACROSS TENANTS — the write succeeds, RLS hides the parent on read, and the
 * load renders with no equipment while quietly holding another org's truck id.
 * Nobody sees an error, and the utilization report for that truck is wrong in a
 * different tenant. A behavior test that only writes VALID rows cannot tell the
 * two shapes apart; only the catalog can, which is why this file exists
 * alongside the behavior proof rather than instead of it.
 *
 * Test 3 drives the cross-tenant attempt for real, so the claim is demonstrated
 * and not merely asserted from `pg_constraint`.
 *
 * GATING: DATABASE_URL alone — owner connection, catalog plus one fixture pair.
 */
const OWNER_URL = process.env.DATABASE_URL?.replace(
  "sslmode=require",
  "sslmode=verify-full"
);

const RUN = `loadeq_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
const ORG_A = `${RUN}_a`;
const ORG_B = `${RUN}_b`;
const TRUCK_B = `${RUN}_truck_b`;
const LOAD_A = `${RUN}_load_a`;

/** Postgres SQLSTATE for foreign_key_violation. */
const FK_VIOLATION = "23503";

describe.skipIf(!OWNER_URL)("PR 1.3 — Load equipment FKs are composite", () => {
  let db: pg.Client;

  beforeAll(async () => {
    db = new pg.Client({ connectionString: OWNER_URL });
    await db.connect();
    await db.query(`SELECT set_config('app.current_org', $1, false)`, [ORG_A]);

    for (const org of [ORG_A, ORG_B]) {
      await db.query(
        `INSERT INTO "Organization" ("id","name","createdAt","updatedAt") VALUES ($1,$1,now(),now())`,
        [org]
      );
    }
    // A truck owned by org B.
    await db.query(
      `INSERT INTO "Truck" ("id","orgId","unitNumber","status","updatedAt")
       VALUES ($1,$2,$3,'Active',now())`,
      [TRUCK_B, ORG_B, `${RUN}-B`]
    );
    // A load owned by org A.
    await db.query(
      `INSERT INTO "Load" ("id","orgId","origin","destination","customerName","updatedAt")
       VALUES ($1,$2,'A','B','Cust',now())`,
      [LOAD_A, ORG_A]
    );
  });

  afterAll(async () => {
    if (!db) return;
    await db
      .query(`DELETE FROM "Organization" WHERE "id" = ANY($1::text[])`, [[ORG_A, ORG_B]])
      .catch(() => {});
    await db.end();
  });

  it.each([
    ["Load_truck_fkey", 2, "r"],
    ["Load_trailer_fkey", 2, "r"],
  ])("%s is a %i-column FK with ON DELETE %s", async (name, cols, del) => {
    const { rows } = await db.query<{ cols: number; confdeltype: string }>(
      `SELECT array_length(conkey, 1) AS cols, confdeltype
         FROM pg_constraint
        WHERE conrelid = 'public."Load"'::regclass AND contype = 'f' AND conname = $1`,
      [name]
    );
    expect(rows, `${name} does not exist on Load`).toHaveLength(1);
    expect(Number(rows[0].cols), `${name} is not composite — cross-tenant satisfiable`).toBe(cols);
    // RESTRICT, not SET NULL: trucks retire via archivedAt and are never hard
    // deleted, so this never fires normally. It exists so an accidental hard
    // delete is LOUD rather than silently blanking equipment off delivered,
    // invoiced loads — erasing the record of which truck actually ran them.
    expect(rows[0].confdeltype, `${name} has the wrong ON DELETE`).toBe(del);
  });

  it("both equipment FKs lead with orgId", async () => {
    const { rows } = await db.query<{ name: string; firstcol: string }>(
      `SELECT con.conname AS name, a.attname AS firstcol
         FROM pg_constraint con
         JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = con.conkey[1]
        WHERE con.conrelid = 'public."Load"'::regclass AND con.contype = 'f'
          AND con.conname IN ('Load_truck_fkey','Load_trailer_fkey')`
    );
    expect(rows).toHaveLength(2);
    for (const r of rows) expect(r.firstcol, `${r.name} does not lead with orgId`).toBe("orgId");
  });

  it("a load CANNOT be assigned another org's truck — demonstrated, not just declared", async () => {
    let code: string | undefined;
    try {
      await db.query(`UPDATE "Load" SET "truckId" = $1 WHERE "id" = $2`, [TRUCK_B, LOAD_A]);
    } catch (e) {
      code = (e as { code?: string }).code;
    }
    // With a single-column truckId FK this UPDATE SUCCEEDS: the Truck row
    // genuinely exists, and RI does not apply the tenant policy.
    expect(code).toBe(FK_VIOLATION);

    const { rows } = await db.query<{ truckId: string | null }>(
      `SELECT "truckId" FROM "Load" WHERE "id" = $1`,
      [LOAD_A]
    );
    expect(rows[0].truckId).toBeNull();
  });

  it("equipment starts NULL — there is deliberately no backfill", async () => {
    // The census measured 4 truck numbers as free text on Driver and ZERO
    // trailers. Inferring assets from legacy Driver fields would fabricate
    // equipment nobody entered, and every capacity and compliance rule
    // downstream would treat it as real.
    const { rows } = await db.query<{ truckId: string | null; trailerId: string | null }>(
      `SELECT "truckId", "trailerId" FROM "Load" WHERE "id" = $1`,
      [LOAD_A]
    );
    expect(rows[0].truckId).toBeNull();
    expect(rows[0].trailerId).toBeNull();
  });
});
