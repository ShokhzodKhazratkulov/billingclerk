import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import { randomUUID } from "node:crypto";
import { seedDriver, seedInspection, seedOrg, teardownOrg } from "../../../tests/helpers/roadside-db";

/**
 * C-24 executed half (ARCH-SPEC-tree2 §9.3): every roadside CHECK refuses a
 * raw-SQL row that violates it, naming the constraint — the DATABASE is the
 * backstop no writer (raw or Prisma) can skip. The vocabulary lockstep is
 * roadside-lockstep.test.ts; this proves the CHECKs are LIVE.
 */
const URL = process.env.DATABASE_URL;
const RUN = `rck-${process.pid}-${Date.now()}-${randomUUID().slice(0, 8)}`;
const ORG_ID = `org-${RUN}`;
const DRIVER_ID = `drv-${RUN}`;
const OK_ID = `ok-${RUN}`;

describe.skipIf(!URL)("roadside CHECK constraints are live (C-24)", () => {
  let pool: pg.Pool;
  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: URL, max: 2 });
    await seedOrg(pool, ORG_ID, `RCK ${RUN}`);
    await seedDriver(pool, ORG_ID, DRIVER_ID, `Driver ${RUN}`);
    await seedInspection(pool, { id: OK_ID, orgId: ORG_ID, reportNumber: `OK-${RUN}`, driverId: DRIVER_ID });
  });
  afterAll(async () => {
    await teardownOrg(pool, ORG_ID);
    await pool.end();
  });

  const insertInspection = (id: string, cols: string, vals: string, params: unknown[]) =>
    pool.query(`INSERT INTO "RoadsideInspection" ("id","orgId","reportNumber","inspectionDate","updatedAt",${cols}) VALUES ($1,$2,$3,'2026-08-30',now(),${vals})`, [id, ORG_ID, `R-${id}`, ...params]);

  it("level 0 and 9 → RoadsideInspection_level_check", async () => {
    await expect(insertInspection(`lvl0-${RUN}`, '"level","driverId"', "$4,$5", [0, DRIVER_ID])).rejects.toMatchObject({ code: "23514", message: expect.stringMatching(/RoadsideInspection_level_check/) });
    await expect(insertInspection(`lvl9-${RUN}`, '"level","driverId"', "$4,$5", [9, DRIVER_ID])).rejects.toMatchObject({ code: "23514", message: expect.stringMatching(/RoadsideInspection_level_check/) });
  });

  it("level 1 with NULL driverId → RoadsideInspection_driver_required_check; level 5 without a driver is accepted", async () => {
    await expect(insertInspection(`nodrv-${RUN}`, '"level"', "$4", [1])).rejects.toMatchObject({ code: "23514", message: expect.stringMatching(/RoadsideInspection_driver_required_check/) });
    await expect(insertInspection(`lvl5-${RUN}`, '"level"', "$4", [5])).resolves.toMatchObject({ rowCount: 1 });
  });

  it("status 'Resolved' → RoadsideInspection_status_check", async () => {
    await expect(insertInspection(`st-${RUN}`, '"level","driverId","status"', "$4,$5,$6", [1, DRIVER_ID, "Resolved"])).rejects.toMatchObject({ code: "23514", message: expect.stringMatching(/RoadsideInspection_status_check/) });
  });

  it("inspectionTime '24:00' and '9:30' → RoadsideInspection_inspectionTime_check; '23:59' accepted", async () => {
    for (const bad of ["24:00", "9:30"]) {
      await expect(pool.query(`UPDATE "RoadsideInspection" SET "inspectionTime" = $2 WHERE id = $1`, [OK_ID, bad])).rejects.toMatchObject({ code: "23514", message: expect.stringMatching(/RoadsideInspection_inspectionTime_check/) });
    }
    await expect(pool.query(`UPDATE "RoadsideInspection" SET "inspectionTime" = '23:59' WHERE id = $1`, [OK_ID])).resolves.toMatchObject({ rowCount: 1 });
  });

  it("a stamp on an Open row → RoadsideInspection_certification_stamp_check; a negative rollup → RoadsideInspection_rollup_check", async () => {
    await expect(pool.query(`UPDATE "RoadsideInspection" SET "certifiedByEmail" = 'x@y' WHERE id = $1`, [OK_ID])).rejects.toMatchObject({ code: "23514", message: expect.stringMatching(/RoadsideInspection_certification_stamp_check/) });
    await expect(pool.query(`UPDATE "RoadsideInspection" SET "totalFineCents" = -1 WHERE id = $1`, [OK_ID])).rejects.toMatchObject({ code: "23514", message: expect.stringMatching(/RoadsideInspection_rollup_check/) });
  });

  const insertViolation = (id: string, unitType: string, fineCents: number, note: string | null, correctedAt: string | null) =>
    pool.query(
      `INSERT INTO "RoadsideViolation" ("id","orgId","inspectionId","section","description","unitType","fineCents","correctionNote","correctedAt","updatedAt")
       VALUES ($1,$2,$3,'393.75','x',$4,$5,$6,$7,now())`,
      [id, ORG_ID, OK_ID, unitType, fineCents, note, correctedAt]
    );

  it("unitType 'Car' → RoadsideViolation_unitType_check", async () => {
    await expect(insertViolation(`ut-${RUN}`, "Car", 0, null, null)).rejects.toMatchObject({ code: "23514", message: expect.stringMatching(/RoadsideViolation_unitType_check/) });
  });

  it("fineCents -1 and 100000001 → RoadsideViolation_fineCents_check; 100000000 accepted", async () => {
    await expect(insertViolation(`fneg-${RUN}`, "Truck", -1, null, null)).rejects.toMatchObject({ code: "23514", message: expect.stringMatching(/RoadsideViolation_fineCents_check/) });
    await expect(insertViolation(`fbig-${RUN}`, "Truck", 100_000_001, null, null)).rejects.toMatchObject({ code: "23514", message: expect.stringMatching(/RoadsideViolation_fineCents_check/) });
    await expect(insertViolation(`fcap-${RUN}`, "Truck", 100_000_000, null, null)).resolves.toMatchObject({ rowCount: 1 });
  });

  it("a correctionNote without correctedAt → RoadsideViolation_correction_check", async () => {
    await expect(insertViolation(`cn-${RUN}`, "Driver", 0, "fixed", null)).rejects.toMatchObject({ code: "23514", message: expect.stringMatching(/RoadsideViolation_correction_check/) });
    await expect(insertViolation(`cnok-${RUN}`, "Driver", 0, "fixed", "2026-09-01")).resolves.toMatchObject({ rowCount: 1 });
  });
});
