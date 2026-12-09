import { describe, it, expect, beforeAll, afterAll } from "vitest";
import pg from "pg";

/**
 * RLS BEHAVIOR proof for the roadside register (SAF-5, ARCH-SPEC-tree2
 * §8.15) — the rls-behavior-compliance.test.ts shape. Two orgs, one
 * inspection + one violation each, owner-seeded; under the real NOBYPASSRLS
 * app role: org A's GUC sees only A's rows in both tables; a same-org INSERT
 * resolves (GRANT + WITH CHECK together); an INSERT attributed to B under
 * A's GUC is rejected (WITH CHECK); an UPDATE of B's row under A's GUC
 * affects 0 rows; NO GUC → 0 rows, no error (C-1 instance 3). Teardown in
 * FK order (§9.2). GATING: both URLs.
 *
 * Falsified by `ALTER TABLE "RoadsideInspection" NO FORCE ROW LEVEL SECURITY`
 * on the fork → rls-ddl-roadside.test.ts reds; THIS file stays green because
 * FORCE only affects table OWNERS and rls_app is not one — recorded as such.
 */
const OWNER_URL = process.env.DATABASE_URL?.replace("sslmode=require", "sslmode=verify-full");
const APP_URL = process.env.RLS_APP_DATABASE_URL?.replace("sslmode=require", "sslmode=verify-full");
const RUN = `roadside_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
const ORG_A = `${RUN}_a`;
const ORG_B = `${RUN}_b`;
const GUC = "app.current_org";

describe.skipIf(!APP_URL || !OWNER_URL)("RLS behavior — roadside rows are visible only to their own org", () => {
  let owner: pg.Client;
  let app: pg.Client;
  const setOrg = (org: string) => app.query(`SELECT set_config($1, $2, false)`, [GUC, org]);

  beforeAll(async () => {
    owner = new pg.Client({ connectionString: OWNER_URL });
    app = new pg.Client({ connectionString: APP_URL });
    await owner.connect();
    await app.connect();
    for (const org of [ORG_A, ORG_B]) {
      await owner.query(`INSERT INTO "Organization" (id, name, "updatedAt") VALUES ($1, $2, now())`, [org, `RLS roadside ${org}`]);
      await owner.query(`INSERT INTO "Driver" (id, "orgId", name, "updatedAt") VALUES ($1, $2, $3, now())`, [`${org}_driver`, org, `Driver ${org}`]);
      await owner.query(
        `INSERT INTO "RoadsideInspection" (id, "orgId", "reportNumber", "inspectionDate", level, "driverId", "updatedAt") VALUES ($1, $2, $3, '2026-08-30', 1, $4, now())`,
        [`${org}_insp`, org, `R-${org}`, `${org}_driver`]
      );
      await owner.query(
        `INSERT INTO "RoadsideViolation" (id, "orgId", "inspectionId", section, description, "unitType", "updatedAt") VALUES ($1, $2, $3, '393.75', 'x', 'Truck', now())`,
        [`${org}_viol`, org, `${org}_insp`]
      );
    }
  });

  afterAll(async () => {
    for (const org of [ORG_A, ORG_B]) {
      await owner?.query(`DELETE FROM "RoadsideViolation" WHERE "orgId" = $1`, [org]);
      await owner?.query(`DELETE FROM "RoadsideInspection" WHERE "orgId" = $1`, [org]);
      await owner?.query(`DELETE FROM "Driver" WHERE "orgId" = $1`, [org]);
      await owner?.query(`DELETE FROM "Organization" WHERE id = $1`, [org]);
    }
    await owner?.end();
    await app?.end();
  });

  it("org A's session sees only A's inspection and violation; org B's only B's", async () => {
    for (const org of [ORG_A, ORG_B]) {
      await setOrg(org);
      expect((await app.query<{ id: string }>(`SELECT id FROM "RoadsideInspection"`)).rows.map((r) => r.id)).toEqual([`${org}_insp`]);
      expect((await app.query<{ id: string }>(`SELECT id FROM "RoadsideViolation"`)).rows.map((r) => r.id)).toEqual([`${org}_viol`]);
    }
  });

  it("a SAME-org INSERT resolves on both tables — GRANT and WITH CHECK together (never only the rejection half)", async () => {
    await setOrg(ORG_A);
    await expect(
      app.query(`INSERT INTO "RoadsideInspection" (id, "orgId", "reportNumber", "inspectionDate", level, "driverId", "updatedAt") VALUES ($1, $2, $3, '2026-08-30', 1, $4, now())`, [`${RUN}_same_insp`, ORG_A, `S-${RUN}`, `${ORG_A}_driver`])
    ).resolves.toMatchObject({ rowCount: 1 });
    await expect(
      app.query(`INSERT INTO "RoadsideViolation" (id, "orgId", "inspectionId", section, description, "unitType", "updatedAt") VALUES ($1, $2, $3, '392.2', 'y', 'Driver', now())`, [`${RUN}_same_viol`, ORG_A, `${RUN}_same_insp`])
    ).resolves.toMatchObject({ rowCount: 1 });
  });

  it("WITH CHECK rejects an INSERT attributed to the other org on both tables", async () => {
    await setOrg(ORG_A);
    await expect(
      app.query(`INSERT INTO "RoadsideInspection" (id, "orgId", "reportNumber", "inspectionDate", level, "driverId", "updatedAt") VALUES ($1, $2, $3, '2026-08-30', 1, $4, now())`, [`${RUN}_smuggled`, ORG_B, `X-${RUN}`, `${ORG_B}_driver`])
    ).rejects.toMatchObject({ code: "42501", message: expect.stringMatching(/row-level security/i) });
    await expect(
      app.query(`INSERT INTO "RoadsideViolation" (id, "orgId", "inspectionId", section, description, "unitType", "updatedAt") VALUES ($1, $2, $3, '392.2', 'y', 'Driver', now())`, [`${RUN}_smuggled_v`, ORG_B, `${ORG_B}_insp`])
    ).rejects.toMatchObject({ code: "42501", message: expect.stringMatching(/row-level security/i) });
  });

  it("an UPDATE aimed at the other org's inspection affects zero rows", async () => {
    await setOrg(ORG_A);
    const res = await app.query(`UPDATE "RoadsideInspection" SET city = 'Smuggled' WHERE id = $1`, [`${ORG_B}_insp`]);
    expect(res.rowCount).toBe(0);
    const check = await owner.query<{ city: string | null }>(`SELECT city FROM "RoadsideInspection" WHERE id = $1`, [`${ORG_B}_insp`]);
    expect(check.rows[0].city).toBeNull();
  });

  it("an UPDATE and a DELETE aimed at the other org's VIOLATION each affect zero rows (panel L1-F2)", async () => {
    await setOrg(ORG_A);
    const upd = await app.query(`UPDATE "RoadsideViolation" SET "fineCents" = 99 WHERE id = $1`, [`${ORG_B}_viol`]);
    expect(upd.rowCount).toBe(0);
    const del = await app.query(`DELETE FROM "RoadsideViolation" WHERE id = $1`, [`${ORG_B}_viol`]);
    expect(del.rowCount).toBe(0);
    const check = await owner.query<{ fineCents: number }>(`SELECT "fineCents" FROM "RoadsideViolation" WHERE id = $1`, [`${ORG_B}_viol`]);
    expect(check.rowCount).toBe(1);
    expect(check.rows[0].fineCents).toBe(0);
  });

  it("with NO org GUC set, both tables return zero rows and do not raise (C-1 instance 3)", async () => {
    await app.query(`SELECT set_config($1, '', false)`, [GUC]);
    expect((await app.query(`SELECT id FROM "RoadsideInspection"`)).rowCount).toBe(0);
    expect((await app.query(`SELECT id FROM "RoadsideViolation"`)).rowCount).toBe(0);
  });
});
