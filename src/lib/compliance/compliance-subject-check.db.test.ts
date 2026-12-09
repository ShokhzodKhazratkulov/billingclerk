import { describe, it, expect, beforeAll, afterAll } from "vitest";
import pg from "pg";
import { randomUUID } from "node:crypto";

/**
 * C-6 — the exactly-one-of subject shape as a DATABASE CHECK
 * (ComplianceDoc_subject_check), and the catalog vocabulary
 * (ComplianceDoc_catalog_check). This is also SAF-3's panel target ahead of
 * time (§8.13): the Org subject's tenancy rests on a CHECK, not an FK — every
 * composite subject FK is vacuously satisfied (NULL) for an Org row, so this
 * constraint is the ONLY thing between "a company document" and an orphan.
 */
const URL = process.env.DATABASE_URL;
const RUN = `csc-${process.pid}-${Date.now()}-${randomUUID().slice(0, 8)}`;
const ORG_ID = `org-${RUN}`;
const DRIVER_ID = `drv-${RUN}`;
const TRUCK_ID = `trk-${RUN}`;
const TRAILER_ID = `trl-${RUN}`;

describe.skipIf(!URL)("ComplianceDoc — subject + catalog CHECKs (C-6)", () => {
  let pool: pg.Pool;

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: URL, max: 4 });
    pool.on("connect", (client) => {
      void client.query(`SET app.current_org = '${ORG_ID}'`);
    });
    await pool.query(
      `INSERT INTO "Organization" ("id","name","createdAt","updatedAt") VALUES ($1,$2,now(),now())`,
      [ORG_ID, `CSC ${RUN}`]
    );
    await pool.query(
      `INSERT INTO "Driver" ("id","orgId","name","createdAt","updatedAt") VALUES ($1,$2,$3,now(),now())`,
      [DRIVER_ID, ORG_ID, `Driver ${RUN}`]
    );
    await pool.query(
      `INSERT INTO "Truck" ("id","orgId","unitNumber","updatedAt") VALUES ($1,$2,$3,now())`,
      [TRUCK_ID, ORG_ID, `unit-${RUN}`]
    );
    await pool.query(
      `INSERT INTO "Trailer" ("id","orgId","unitNumber","trailerType","nominalVehicleCapacity","updatedAt")
       VALUES ($1,$2,$3,'CarHauler',9,now())`,
      [TRAILER_ID, ORG_ID, `tr-${RUN}`]
    );
  });

  afterAll(async () => {
    await pool?.end();
  });

  it("('Driver', driverId NULL) raises 23514 on ComplianceDoc_subject_check", async () => {
    await expect(
      pool.query(
        `INSERT INTO "ComplianceDoc" ("id","orgId","subjectType","docClass","category","updatedAt")
         VALUES ($1,$2,'Driver','Document','CDL',now())`,
        [`bad1-${RUN}`, ORG_ID]
      )
    ).rejects.toThrow(/ComplianceDoc_subject_check/);
  });

  it("('Driver', driverId + truckId both set) raises 23514", async () => {
    await expect(
      pool.query(
        `INSERT INTO "ComplianceDoc" ("id","orgId","subjectType","driverId","truckId","docClass","category","updatedAt")
         VALUES ($1,$2,'Driver',$3,$4,'Document','CDL',now())`,
        [`bad2-${RUN}`, ORG_ID, DRIVER_ID, TRUCK_ID]
      )
    ).rejects.toThrow(/ComplianceDoc_subject_check/);
  });

  it("('Org', driverId NOT NULL) raises 23514", async () => {
    await expect(
      pool.query(
        `INSERT INTO "ComplianceDoc" ("id","orgId","subjectType","driverId","docClass","category","updatedAt")
         VALUES ($1,$2,'Org',$3,'Filing','MCCertificate',now())`,
        [`bad3-${RUN}`, ORG_ID, DRIVER_ID]
      )
    ).rejects.toThrow(/ComplianceDoc_subject_check/);
  });

  it("('Truck', trailerId NOT NULL) raises 23514", async () => {
    await expect(
      pool.query(
        `INSERT INTO "ComplianceDoc" ("id","orgId","subjectType","truckId","trailerId","docClass","category","updatedAt")
         VALUES ($1,$2,'Truck',$3,$4,'Document','Other',now())`,
        [`bad4-${RUN}`, ORG_ID, TRUCK_ID, TRAILER_ID]
      )
    ).rejects.toThrow(/ComplianceDoc_subject_check|ComplianceDoc_catalog_check/);
  });

  it("('Org','CDL','Agreement') raises 23514 on ComplianceDoc_catalog_check — CDL is not a declared Org category at all", async () => {
    await expect(
      pool.query(
        `INSERT INTO "ComplianceDoc" ("id","orgId","subjectType","docClass","category","updatedAt")
         VALUES ($1,$2,'Org','Agreement','CDL',now())`,
        [`bad5-${RUN}`, ORG_ID]
      )
    ).rejects.toThrow(/ComplianceDoc_catalog_check/);
  });

  it("an unknown category for a real subject raises 23514 on ComplianceDoc_catalog_check", async () => {
    await expect(
      pool.query(
        `INSERT INTO "ComplianceDoc" ("id","orgId","subjectType","driverId","docClass","category","updatedAt")
         VALUES ($1,$2,'Driver',$3,'Document','Hazmat',now())`,
        [`bad6-${RUN}`, ORG_ID, DRIVER_ID]
      )
    ).rejects.toThrow(/ComplianceDoc_catalog_check/);
  });

  it("every valid shape succeeds for ALL FOUR subjects (FLT-1/SAF-3 widened Truck/Trailer/Org — this is what changed since tree 1)", async () => {
    await expect(
      pool.query(
        `INSERT INTO "ComplianceDoc" ("id","orgId","subjectType","driverId","docClass","category","updatedAt")
         VALUES ($1,$2,'Driver',$3,'Document','Insurance',now())`,
        [`ok-driver-${RUN}`, ORG_ID, DRIVER_ID]
      )
    ).resolves.toBeDefined();
    await expect(
      pool.query(
        `INSERT INTO "ComplianceDoc" ("id","orgId","subjectType","docClass","category","updatedAt")
         VALUES ($1,$2,'Org','Filing','MCCertificate',now())`,
        [`ok-org-${RUN}`, ORG_ID]
      )
    ).resolves.toBeDefined();
    await expect(
      pool.query(
        `INSERT INTO "ComplianceDoc" ("id","orgId","subjectType","truckId","docClass","category","updatedAt")
         VALUES ($1,$2,'Truck',$3,'Document','Registration',now())`,
        [`ok-truck-${RUN}`, ORG_ID, TRUCK_ID]
      )
    ).resolves.toBeDefined();
    await expect(
      pool.query(
        `INSERT INTO "ComplianceDoc" ("id","orgId","subjectType","trailerId","docClass","category","updatedAt")
         VALUES ($1,$2,'Trailer',$3,'Document','Registration',now())`,
        [`ok-trailer-${RUN}`, ORG_ID, TRAILER_ID]
      )
    ).resolves.toBeDefined();
  });

  it("the Truck/Trailer power-unit ASYMMETRY is a catalog_check matter, not a subject-shape one: IrpCabCard is valid for Truck but not Trailer", async () => {
    await expect(
      pool.query(
        `INSERT INTO "ComplianceDoc" ("id","orgId","subjectType","truckId","docClass","category","updatedAt")
         VALUES ($1,$2,'Truck',$3,'Document','IrpCabCard',now())`,
        [`ok-truck-cabcard-${RUN}`, ORG_ID, TRUCK_ID]
      )
    ).resolves.toBeDefined();
    await expect(
      pool.query(
        `INSERT INTO "ComplianceDoc" ("id","orgId","subjectType","trailerId","docClass","category","updatedAt")
         VALUES ($1,$2,'Trailer',$3,'Document','IrpCabCard',now())`,
        [`bad-trailer-cabcard-${RUN}`, ORG_ID, TRAILER_ID]
      )
    ).rejects.toThrow(/ComplianceDoc_catalog_check/);
  });

  it("§8.4 widened-vocabulary case: ('Org', a REAL driverId, NULL, NULL, 'Document', 'UCR') raises ComplianceDoc_subject_check, not the catalog check — a shape zod's refine never sees", async () => {
    // UCR is a genuinely valid ('Org','UCR','Document') catalog triple after
    // FLT-1/SAF-3's widening, so this row passes ComplianceDoc_catalog_check
    // cleanly — ComplianceDoc_subject_check is the ONLY thing standing
    // between it and an orphan row that says 'Company' while carrying a
    // driverId (§12.1's exact harm: subjectWhere({type:'Org'}) filters on
    // subjectType alone, so the row would silently attribute a driver's
    // document to the company).
    await expect(
      pool.query(
        `INSERT INTO "ComplianceDoc" ("id","orgId","subjectType","driverId","truckId","trailerId","docClass","category","updatedAt")
         VALUES ($1,$2,'Org',$3,NULL,NULL,'Document','UCR',now())`,
        [`bad7-${RUN}`, ORG_ID, DRIVER_ID]
      )
    ).rejects.toThrow(/ComplianceDoc_subject_check/);
  });
});
